# teepick-engine

The draw engine of **[teepick](https://teepick.net)**, a free community game site (no money; points have no cash value).
Every round result on teepick is made by this engine, which runs inside an **Intel TDX TEE on Phala Cloud (dstack)**.
This repository is everything that runs there: `src/` (no npm dependencies), the `Dockerfile`, and `deploy/docker-compose.yml`.

## What the engine guarantees

| Rule | Where |
|---|---|
| Round seeds exist only inside the TEE: `seed = HMAC-SHA256(master, "teepick-seed-v1|game|slot")`, `master` derived from a key the dstack KMS gives only to this app. Nothing secret is on disk. | `src/core.js`, `src/tee.js` |
| A round is sealed before picks open: the engine signs `seed_hash = sha256(seed)` when the site opens it. | `/round/open` |
| One round id per slot; the same slot always has the same seed, so nothing can be drawn twice. | `src/engine.js` |
| The seed is revealed only at or after `draws_at`, publicly at `/round` (no token). Every opened round is listed at `/rounds`, so a result cannot be hidden. | `src/engine.js` |
| After picks close the site commits `sha256(picks)`; the engine signs it and includes it in the reveal. | `/round/picks` |
| `result = fair.compute(game, round_id, seed)` — `src/fair.js` is byte-identical to `https://teepick.net/fair.js`. | `src/fair.js` |
| The TEE clock is confirmed against two TLS time sources every minute; open/commit/reveal are refused otherwise. | `src/engine.js` |
| Signing key: ECDSA P-256, derived in the TEE and bound to the Intel TDX quote (`report_data = sha256("teepick-engine-key-v1|" + spki + "|" + rules_hash)`). | `src/tee.js` |

What the site operator can still do: void a round (listed publicly with a reason) and decide which picks to accept before
the picks hash is committed. It cannot choose, see early, or change a seed or a result.

## Before a round starts: the pre-round proof

When teepick opens a round, the engine signs one message **before anyone can pick**:

`game, slot, round_id, opens_at, closes_at, draws_at, seed_hash, opened_at, rules_hash, engine_commit, image, compose_hash`

- `rules_hash` = sha256 of the published rules bundle (`GET /rules`, rebuild with `node tools/rules.mjs`): the exact
  algorithm, exact probability of every outcome (fractions), rewards and timing of every game.
- `rules_hash` and the signing public key are both bound into the Intel TDX quote: `report_data = sha256("teepick-engine-key-v1|" + spki + "|" + rules_hash)`.
- `image` / `compose_hash` / `engine_commit` = what the TEE measured; the GitHub Release of the version lists the image digest and commit.

So, before picking, anyone can check by comparing strings: this round is sealed (seed_hash), by this public code
(commit, image, compose hash on trust.phala.com), under these published rules (rules_hash), with a key that only exists in that TEE.

The engine's only inputs that affect anything are `POST /round/open {game, slot, round_id}` (the current slot only, once)
and `POST /round/picks {game, slot, picks_hash}` (after picks close, once). Neither can influence the seed or the result.

## Timing

`draws_at = slot × cycle_sec × 1000` (Unix ms), `opens_at = draws_at − cycle`, `closes_at = draws_at − close_before`.
Games and cycles: `src/games.js` (ball/ladder/number/race 300 s, speedball 180 s, studioball 600 s, wheel 180 s, crash 60 s; picks close 10 s before; speedball and studioball use the ball algorithm, fair-1.1.0).

## Routes

| Route | |
|---|---|
| `GET /ai` | human/AI-readable report (HTML, no scripts) |
| `GET /rules` | the rules bundle and `rules_hash` |
| `GET /info` · `/.well-known/teepick-engine.json` | version, commit, git ids of loaded files, key, report_data, TEE app id, compose hash, clock |
| `GET /attestation` | TDX quote, event log, vm config, appCompose, KMS key signature chain |
| `GET /round?game=&slot=` | open message+signature; picks commitment; reveal (seed, result) after `draws_at` |
| `GET /rounds?game=&limit=` | recent rounds |
| `POST /round/open` · `/round/picks` | site only (`Authorization: Bearer ENGINE_TOKEN`) |

## Verify

```bash
git clone https://github.com/tencasinoofficial/teepick-engine && cd teepick-engine
git checkout <commit from /info>
node tools/check-deployment.mjs <engine address>          # the live engine is this repository (Node 22+, no deps)
node tools/verify-round.mjs <engine address> <game> <slot> # one round, end to end, compared with teepick.net
```

`check-deployment.mjs`: genuine Intel quote (Phala TEE Attestation Explorer) · report_data binds the key · SHA-256(appCompose)
= compose hash · the compose pins the image digest · the GitHub Release lists that digest and commit · git ids of the files
the engine loaded = this commit · teepick.net/fair.js = src/fair.js · the measured compose is `deploy/docker-compose.yml`,
only `ENGINE_TOKEN` is set outside the repository · the OS image is the production image in `deploy/tee-os.txt`.

## Rebuild the image yourself

```bash
git checkout <commit>
SOURCE_DATE_EPOCH=$(git log -1 --pretty=%ct) docker buildx build --platform linux/amd64 \
  --build-arg GIT_COMMIT=$(git rev-parse HEAD) --provenance=false --sbom=false \
  --output type=oci,dest=engine.tar,rewrite-timestamp=true .
```

The digest equals the one in the GitHub Release and in `deploy/docker-compose.yml`.

## Test

`npm test` (Node 22+).

MIT License.

// git ids of the files the engine actually loaded, computed the way git does.
// blob id = SHA-1("blob <size>\0" + bytes); tree id = SHA-1("tree <size>\0" + entries "<mode> <name>\0" + 20-byte id, sorted).
// Compare with https://api.github.com/repos/<repo>/git/trees/<commit> (the src entry and package.json) — two strings.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const sha1 = (head, body) => crypto.createHash('sha1').update(Buffer.concat([Buffer.from(head), body])).digest('hex');
const blobId = bytes => sha1(`blob ${bytes.length}\0`, bytes);
function treeId(dir, skip = []) {
  const ents = fs.readdirSync(dir, { withFileTypes: true }).filter(f => !skip.includes(f.name)).map(f => {
    const p = path.join(dir, f.name);
    return f.isDirectory() ? { name: f.name, key: f.name + '/', mode: '40000', id: treeId(p) } : { name: f.name, key: f.name, mode: '100644', id: blobId(fs.readFileSync(p)) };
  });
  ents.sort((a, b) => Buffer.compare(Buffer.from(a.key), Buffer.from(b.key)));
  const body = Buffer.concat(ents.map(e => Buffer.concat([Buffer.from(`${e.mode} ${e.name}\0`), Buffer.from(e.id, 'hex')])));
  return sha1(`tree ${body.length}\0`, body);
}
module.exports = { blobId, treeId };

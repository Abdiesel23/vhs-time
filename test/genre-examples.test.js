'use strict';
// Every genre in the vote has its own search examples on the picker's screen ("e.g. The Thing, Get Out").
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { GENRES } = require('../src/tmdb');

test('every vote genre has search examples', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'home.js'), 'utf8');
  const table = src.slice(
    src.indexOf('const GENRE_EXAMPLES = {'),
    src.indexOf('};', src.indexOf('const GENRE_EXAMPLES = {')),
  );
  for (const g of GENRES) {
    const key = g.name.toLowerCase();
    assert.ok(table.includes(`'${key}':`) || table.includes(`\n  ${key}:`), `no examples for ${g.name}`);
  }
});

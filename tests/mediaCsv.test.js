import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv, productsFromCsv, splitImageCell } from '../server/mediaCsv.js';

test('parseCsv handles quotes, doubled quotes, line breaks in cells and a BOM', () => {
  const rows = parseCsv('﻿a,b\r\n"x, y","he said ""hi"""\r\n"line\nbreak",z\n');
  assert.deepEqual(rows, [['a', 'b'], ['x, y', 'he said "hi"'], ['line\nbreak', 'z']]);
});

test('splitImageCell splits on pipes, newlines and commas, keeps http(s) only, drops duplicates', () => {
  const links = splitImageCell('https://a.com/1.jpg | https://a.com/2.jpg\nhttps://a.com/1.jpg, http://b.com/3.png | ftp://x/4.jpg | notalink');
  assert.deepEqual(links, ['https://a.com/1.jpg', 'https://a.com/2.jpg', 'http://b.com/3.png']);
});

test('productsFromCsv reads the extension export and names folders from the URL when there is no SKU', () => {
  const csv = [
    'platform,productId,name,url,sku,images',
    'generic,https://shop.com/products/brass-lamp,"Brass Lamp, big",https://shop.com/products/brass-lamp,,https://shop.com/a.jpg | https://shop.com/b.jpg',
    'generic,42,Idol,https://shop.com/products/idol,SKU1,https://shop.com/c.jpg',
    'generic,43,No images,https://shop.com/products/none,,',
  ].join('\r\n');
  const result = productsFromCsv(csv);
  assert.equal(result.products.length, 2);
  assert.equal(result.skipped, 1);
  assert.equal(result.url, 'https://shop.com/products/brass-lamp');
  assert.equal(result.products[0].name, 'Brass Lamp, big');
  assert.equal(result.products[0].productId, '');
  assert.equal(result.products[0].slug, 'brass-lamp');
  assert.deepEqual(result.products[0].images, ['https://shop.com/a.jpg', 'https://shop.com/b.jpg']);
  assert.equal(result.products[1].productId, '42');
  assert.equal(result.products[1].sku, 'SKU1');
});

test('productsFromCsv groups a Shopify import file by handle', () => {
  const csv = [
    'Handle,Title,Variant SKU,Image Src,Image Position',
    'lamp,Brass Lamp,L1,https://cdn.com/1.jpg,1',
    'lamp,,,https://cdn.com/2.jpg,2',
    'idol,Idol,I1,https://cdn.com/3.jpg,1',
  ].join('\n');
  const result = productsFromCsv(csv);
  assert.equal(result.products.length, 2);
  assert.deepEqual(result.products[0].images, ['https://cdn.com/1.jpg', 'https://cdn.com/2.jpg']);
  assert.equal(result.products[0].sku, 'L1');
  assert.equal(result.products[1].name, 'Idol');
});

test('productsFromCsv explains what is wrong with an unusable file', () => {
  assert.match(productsFromCsv('name,price\nA,1').error, /No image column/);
  assert.match(productsFromCsv('name,images\nA,').error, /None of the rows/);
  assert.match(productsFromCsv('name,images').error, /no product rows/);
});

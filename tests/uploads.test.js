import test from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import sharp from 'sharp';
import { deleteUploads, readUpload, saveUpload, uploadPath } from '../server/uploads.js';

const JOB = '00000000-test-0000-0000-000000000000';
const picture = (format) => sharp({ create: { width: 8, height: 4, channels: 3, background: '#c33' } })[format]().toBuffer();

test.after(() => deleteUploads(JOB));

test('a picture is stored under this job and can be read back', async () => {
  const bytes = await picture('png');
  const { url, error } = await saveUpload(JOB, bytes);
  assert.equal(error, undefined);
  assert.match(url, new RegExp(`^/api/jobs/${JOB}/uploads/[a-f0-9]{16}\\.png$`));
  assert.deepEqual(await readUpload(JOB, url.split('/').pop()), bytes);
});

test('a photo with a rotation flag is stored upright', async () => {
  const sideways = await sharp(await picture('jpeg')).withMetadata({ orientation: 6 }).jpeg().toBuffer();
  const { url } = await saveUpload(JOB, sideways);
  const meta = await sharp(await readUpload(JOB, url.split('/').pop())).metadata();
  assert.deepEqual([meta.width, meta.height], [4, 8]);
});

test('files that are not supported pictures are refused', async () => {
  for (const bytes of [Buffer.from('hello'), Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>'), Buffer.alloc(0)]) {
    assert.ok((await saveUpload(JOB, bytes)).error);
  }
});

test('only upload addresses map to a file', async () => {
  assert.equal(uploadPath('https://s.com/a.jpg'), null);
  assert.equal(uploadPath('/api/jobs/x/uploads/../../../package.json'), null);
  assert.equal(await readUpload(JOB, '../../package.json'), null);
});

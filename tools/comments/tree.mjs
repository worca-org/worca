import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { clean, review } from './clean.mjs';
import { decode } from './text.mjs';

function forEachFile(root, files, work) {
  const failures = [];
  for (const file of files) {
    const path = join(root, file);
    try {
      work(file, decode(readFileSync(path)), path);
    } catch (error) {
      failures.push({ file, reason: error.message });
    }
  }
  return failures;
}

export function checkFiles(root, files) {
  const comments = [];
  const failures = forEachFile(root, files, (file, source) => {
    comments.push(...review(source, file).map((comment) => ({ file, ...comment })));
  });
  return {
    files: files.length,
    refused: comments.filter(({ refusal }) => refusal),
    kept: comments.filter(({ refusal }) => !refusal),
    failures,
  };
}

export function cleanFiles(root, files) {
  const deleted = [];
  const failures = forEachFile(root, files, (file, source, path) => {
    const cleaned = clean(source, file);
    if (cleaned === source) return;
    writeFileSync(path, cleaned);
    const refused = review(source, file).filter(({ refusal }) => refusal);
    deleted.push(...refused.map((comment) => ({ file, ...comment })));
  });
  return { files: files.length, deleted, failures };
}

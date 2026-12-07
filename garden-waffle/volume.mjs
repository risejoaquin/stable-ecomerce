import {chownSync, lstatSync, mkdirSync} from 'node:fs';
// Railway assigns volume ownership at mount time. Prepare the data directory,
// then drop to the image's non-root node account before importing the server.
if (process.getuid?.() === 0) {
  const directory = '/app/data';
  mkdirSync(directory, { recursive: true, mode: 0o750 });
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Invalid Garden Waffle data directory');
  chownSync(directory, 1000, 1000);
  process.setgroups([]);
  process.setgid(1000);
  process.setuid(1000);
}

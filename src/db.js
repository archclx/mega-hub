import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export function openDb (path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  // password and proxy are encrypted blobs (proxy URLs often carry credentials)
  db.exec(`create table if not exists accounts (
    id integer primary key,
    label text not null,
    email text not null,
    password text not null,
    proxy text
  );
  create table if not exists settings (key text primary key, value text not null)`)
  // added after v0.1: per-account colour
  const cols = db.prepare('pragma table_info(accounts)').all().map(c => c.name)
  if (!cols.includes('color')) db.exec('alter table accounts add column color text')
  // saved MEGA session (encrypted), so restarts resume instead of logging in again
  if (!cols.includes('session')) db.exec('alter table accounts add column session text')
  return db
}

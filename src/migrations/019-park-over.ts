// A task set aside while it was stopped on its person keeps what it was stopped on (`TaskRow.parkOver`).
import type { DatabaseSync } from "node:sqlite";
import type { Migration } from "../store-migrations.ts";

export const migration: Migration = {
  version: 19,
  name: "a park keeps what it covers",
  up: (db: DatabaseSync) => db.exec("ALTER TABLE conversations ADD COLUMN park_over TEXT"),
};

import { DatabaseSync } from 'node:sqlite'

export const TAGS = ['project_tags', 'project_id', 'tag_id'] as [string, string, string]
export const MEMBERS = ['project_members', 'project_id', 'user_id'] as [string, string, string]

/** The projects schema shared by the database tests */
export const SCHEMA = `
	PRAGMA foreign_keys = ON;
	CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, status TEXT);
	CREATE TABLE tags (id INTEGER PRIMARY KEY);
	CREATE TABLE users (id INTEGER PRIMARY KEY);
	CREATE TABLE project_tags (
		project_id INTEGER NOT NULL REFERENCES projects(id),
		tag_id INTEGER NOT NULL REFERENCES tags(id),
		PRIMARY KEY (project_id, tag_id)
	);
	CREATE TABLE project_members (
		project_id INTEGER NOT NULL REFERENCES projects(id),
		user_id INTEGER NOT NULL REFERENCES users(id),
		PRIMARY KEY (project_id, user_id)
	);
`

/** Rows for {@link SCHEMA} */
export const SEED = `
	INSERT INTO projects VALUES (1, 'alpha', 'open'), (2, 'beta', NULL), (3, 'gamma', 'done');
	INSERT INTO tags VALUES (1), (2), (3), (4);
	INSERT INTO users VALUES (1), (2), (3);
	INSERT INTO project_tags VALUES (1, 1), (1, 2), (1, 3), (3, 1);
	INSERT INTO project_members VALUES (1, 1), (1, 2);
`

/**
 * An in-memory database with the projects schema
 *
 * @param extra More SQL to run after the schema, e.g. {@link SEED}
 */
export function createDb(extra = '') {
	const db = new DatabaseSync(':memory:')
	db.exec(SCHEMA + extra)
	return db
}

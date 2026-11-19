import { openDatabase } from "../src/db.mjs";
import { createUser } from "../src/domain.mjs";
const db = openDatabase();
const name = process.argv[2] || "admin";
const result = createUser(db, { name });
console.log(JSON.stringify({ id: result.id, name: result.name, token: result.token }));
db.close();

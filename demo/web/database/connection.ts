import {Pool} from "pg";
const db=new Pool({connectionString:process.env.DATABASE_URL});
export const getPool=()=>db;
export const query=db.query.bind(db);

// Run by sql.test.ts in its own process: add one to a counter, `count` times,
// each as a read followed by a write.
import { openSql } from "../../src/host/sql.ts";

const [path, count] = process.argv.slice(2);
const sql = openSql(path!);
for (let i = 0; i < Number(count); i++) {
  sql.transaction(() => {
    const [row] = sql.all<{ n: number }>("SELECT n FROM counter WHERE id = 1");
    sql.run("UPDATE counter SET n = ? WHERE id = 1", row!.n + 1);
  });
}
sql.close();

import { createApp } from "./app.js";
import { readConfig } from "./config.js";
import { connect, migrate } from "./database.js";

const config = readConfig(process.env);
const db = connect(config.databaseUrl);
await migrate(db);

const server = createApp({ db, appUrl: config.appUrl, google: config.google }).listen(
  config.port,
  (error) => {
    if (error) throw error;
    console.log(`TripSplit is running at ${config.appUrl}`);
  },
);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    server.close(() => void db.end());
  });
}

# Quickstart: SQLite Real Persistence

## Defaults

- Normal API database: `data/opspilot.db`
- Override: set `OPSPILOT_DB=D:\path\opspilot.db`
- Tests: pass `:memory:` to `SqliteOpsStore`

The API and store create the data directory and schema automatically.

## Validation

```powershell
node --import tsx --test "src/**/*.test.ts"
npm run typecheck
npm run dev
npm run arena -- --input "Resuma o estado do plantão"
npm run bench
```

Expected outcomes:

1. `:memory:` store tests can seed, list, open, resolve, filter, and enforce checks.
2. Seeding twice does not duplicate services, alerts, incidents, or runbooks.
3. Closing and reopening a file-backed store preserves open/resolved incidents.
4. `POST /chat` starts through SQLite with no `DATABASE_URL`, MySQL server, or external migration step.
5. Benchmarks run entirely against `InMemoryOpsStore`.

## API smoke test

```powershell
Invoke-RestMethod `
  -Uri http://localhost:3000/chat `
  -Method Post `
  -ContentType "application/json" `
  -Body '{"message":"Resuma o estado do plantão","strategy":"react","reflect":false}'
```

## SQLite verification

The default database is `data/opspilot.db` and is ignored by Git.

```powershell
npm run seed
npm run dev
```

`npm run seed` should report 5 services, 6 alerts, 0 incidents, and 3 runbooks.
The API should start listening on port 3000 without `DATABASE_URL`, MySQL, Sequelize, or Umzug.

# TripSplit

A mobile-friendly web app for sharing trip and household expenses. The stack is
Node.js, Express, PostgreSQL and React, all in TypeScript.

So far it has the money calculations, in `packages/calculations`: splitting an
expense, balances, and who should pay whom. They have no dependencies, so the
backend and the web app can both use them.

## Commands

Needs Node.js 22.12 or later.

```sh
npm install
npm test
npm run typecheck
npm run build
```

-- Runs once, when the dev database volume is first created.
-- Development-only credentials; production creates this role by hand with a real password.
CREATE ROLE portfolio_api LOGIN PASSWORD 'dev' CREATEDB;
CREATE SCHEMA app AUTHORIZATION portfolio_api;
-- sqlx runs `CREATE SCHEMA IF NOT EXISTS app` before migrating, and Postgres checks
-- this privilege even when the schema already exists.
GRANT CREATE ON DATABASE portfolio TO portfolio_api;
-- The API never needs v1's tables: it gets no rights on `public`.
REVOKE ALL ON SCHEMA public FROM portfolio_api;

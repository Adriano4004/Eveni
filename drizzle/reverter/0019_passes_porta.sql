-- Reverte drizzle/0019_passes_porta.sql. Só para uso manual, depois de revisto.
-- Apaga as entradas registadas à porta, as ligações de porteiro e a chave dos passes (os códigos QR já
-- enviados deixam de valer).
DROP TABLE IF EXISTS "checkins";
DROP TABLE IF EXISTS "door_links";
DROP INDEX IF EXISTS "guests_chave_passe";
ALTER TABLE "guests" DROP COLUMN IF EXISTS "pass_key";
DELETE FROM drizzle.__drizzle_migrations WHERE created_at = (SELECT max(created_at) FROM drizzle.__drizzle_migrations);

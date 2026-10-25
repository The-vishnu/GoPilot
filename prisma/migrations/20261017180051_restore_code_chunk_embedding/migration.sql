-- This is an empty migration.
ALTER TABLE "CodeChunk"
ADD COLUMN "embedding" vector(1536);
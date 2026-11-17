-- A line no longer stands in the middle or at the end: blocks.align goes,
-- the one change to stored records since the 0.0.1 this release replaces.
UPDATE blocks
SET data = json_remove(data, '$.align')
WHERE json_extract(data, '$.align') IS NOT NULL;

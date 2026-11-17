-- The page list keeps no link mark: a page's backlinks are shown under its
-- title, and a block's at its left. pages.linked, which kept the mark for a
-- page whose paragraphs a window does not read, goes.
-- destructive-approved: pages.linked on every page that holds it, the page list's link mark, which nothing reads after this release (Winston, 2026-11-16: "Delete")
UPDATE pages
SET data = json_remove(data, '$.linked')
WHERE json_extract(data, '$.linked') IS NOT NULL;

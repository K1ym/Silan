-- A Select's and a Multi-select's options carry a colour, as Notion's do:
-- each option a database's property names becomes { name, color }, in Notion's
-- grey, the colour it was drawn in until now. The order of the options, and
-- every other property, stay as they were.
UPDATE pages
SET data = json_set(data, '$.database.properties', json((
  SELECT json_group_array(
    CASE WHEN json_type(property.value, '$.options') = 'array'
      THEN json_set(property.value, '$.options', json((
        SELECT json_group_array(
          CASE WHEN option.type = 'text'
            THEN json_object('name', option.value, 'color', 'default')
            ELSE json(option.value)
          END)
        FROM (SELECT * FROM json_each(property.value, '$.options') ORDER BY key) AS option)))
      ELSE json(property.value)
    END)
  FROM (SELECT * FROM json_each(data, '$.database.properties') ORDER BY key) AS property)))
WHERE EXISTS (
  SELECT 1
  FROM json_each(data, '$.database.properties') AS property,
       json_each(property.value, '$.options') AS option
  WHERE option.type = 'text'
);

export const CONSOLE_EXAMPLES = [
  {
    id: 'status',
    label: 'Facts by status',
    cypher: 'MATCH (f:Fact)\nRETURN f.status AS status, count(*) AS facts\nORDER BY status',
  },
  {
    id: 'sources',
    label: 'Who said what',
    cypher:
      'MATCH (f:Fact)-[:FROM]->(ep:Episode)\nRETURN ep.tool AS tool, ep.source AS source,\n       f.slot AS slot, f.status AS status\nORDER BY ep.at',
  },
  {
    id: 'chain',
    label: 'Version chains',
    cypher:
      'MATCH p = (newer:Fact)-[:SUPERSEDES*1..10]->(older:Fact)\nRETURN newer.text AS newer, older.text AS older,\n       older.status AS older_status, length(p) AS hops',
  },
  {
    id: 'blast',
    label: 'Decisions per source',
    cypher:
      'MATCH (d:Decision)-[:BASED_ON]->(:Fact)-[:FROM]->(ep:Episode)\nRETURN ep.source AS source, collect(DISTINCT d.summary) AS decisions,\n       count(DISTINCT d) AS n\nORDER BY n DESC',
  },
  {
    id: 'schema',
    label: 'Schema',
    cypher: 'SHOW CONSTRAINTS YIELD name, labelsOrTypes, properties\nRETURN name, labelsOrTypes, properties',
  },
] as const;

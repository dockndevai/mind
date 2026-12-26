# @openclaw-mind/mind-graph

Lets the persona ask questions that cross MIND's separate records: what touched a repository last month, which skills failed on bugfix-like jobs, which past jobs were like a new one and how they ended. The graph tools only read `state/graph/`, which the watcher derives from MIND's own files every `graph.rebuildEveryMinutes` (15). `mind_problems` reads the job records themselves, so it is always current. Nothing is recorded by hand and nothing here changes anything.

| Tool | What it does |
|---|---|
| `mind_graph_find({ type?, text?, where?, since?, limit? })` | Entities by type, words and properties, newest first. |
| `mind_graph_neighbors({ id, relation?, direction?, depth?, since?, limit? })` | What is connected to one entity, up to 3 hops. |
| `mind_graph_similar_jobs({ repo?, project?, type?, skills?, text?, k? })` | Past jobs most like a described one, with how each ended and why it matched. |
| `mind_problems({ project?, limit? })` | What stopped past jobs, why and what fixed it, and how jobs did before and after agents were told about past problems. |

The vocabulary is `packages/contracts/src/ontology.ts`. See ARCHITECTURE.md, "Ontology and graph". Config is `{ mindHome }`, set by `mind setup`. See [docs/development/extensions.md](../../docs/development/extensions.md).

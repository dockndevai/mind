# @openclaw-mind/mind-projects

Gives the persona the project registry as agent tools. The registry and the job store are in `services/harness`; this package validates input with zod and phrases results.

| Tool | What it does |
|---|---|
| `mind_projects()` | Lists projects with repositories, job limit and running, queued and waiting counts. |
| `mind_project_add(repo, name?, maxActiveJobs?)` | Registers a git repository as a project. The name is inferred from the repository folder when omitted. Registering again changes nothing. |
| `mind_project_create(path)` | Makes a new folder inside the user's home with a git repository and a first commit, and registers it. Refuses a folder that holds anything. |
| `mind_repo_create(repo, name?, description?)` | Creates a private GitHub repository for a registered project with no `origin`, through the `gh` login, and pushes the current branch. Never public. Refuses when the commits hold something that looks like a secret. |
| `mind_project_board(name)` | One project's limit, slots in use, running, queued and waiting jobs, and the five latest finished. |

Policy files are not set here. The user does that with `mind project add --policy`.

Config is `{ mindHome }`, set by `mind setup`. See [docs/development/extensions.md](../../docs/development/extensions.md).

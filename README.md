# Agents wall

We made this page to see every agent at work from one place, on your own machine. Each thread has a title, and the cards of its agents stand side by side under it. The one that leads goes first, then its helpers, then theirs. When a line is full, the cards go on in the next one.

![The wall of a project called garden. The painter's thread has three cards and the gardener's has six, each with its agent's ticket, its model and the last things it wrote. Six of the cards also show a picture or a film.](docs/screenshots/the-wall.webp)

We made up the garden and its agents for these pictures.

A card says which model its agent runs on, or "model not known" when its thread doesn't say. It shows the last things its agent wrote and the pictures and films it made or looked at, with the newest at the bottom. It grows when the pointer is over it, and one click opens the thread in the chat app. At first we only show the agents at work. A button in each thread brings back the ones that have finished. A list at the side has the threads where nobody is working any more.

![The painter's card, grown under the pointer. It says that the agent is working now on the model Fern 2.1, and that its ticket, "Paint the garden gate", is ready for review. Below are the picture of a blue garden gate and what the agent wrote about it.](docs/screenshots/one-card.webp)

The wall shows one project at a time. The row at the top has every project of the chat app that has agents. It says how many are at work in each, and one click changes to it. Each project has its own address, such as http://127.0.0.1:8790/?project=garden, so you can keep one per project. When you open the wall with no project in the address, it shows the last one you opened.

At the end of that row there's a link to the roadmap, at http://127.0.0.1:8790/roadmap. It opens the roadmap of the project you're looking at. A project with no roadmap of its own opens your central page, and the links there lead to the others.

![The row of projects. The garden is open with 9 agents at work, the greenhouse has none, the orchard has 2 and the pond has 1. The link to the roadmap is at the right end.](docs/screenshots/the-projects.webp)

Under its name, each card shows the ticket of its thread. You see the ticket's name, how far it is, and a link to its roadmap and to its pull request when it has them. One click opens each of them in Brave on Windows. A card whose thread has no ticket says "no ticket".

## Before the first start

The wall runs on Linux inside Windows. It needs Node 24.2 or newer and nothing from npm. We make the small pictures with ImageMagick (`convert`) and `ffmpeg`, so you need both.

You have to tell it where your folders are. Write them in a file called `settings.json` beside `wall.js`. Git leaves that file out.

```json
{
  "sessions": "~/path/to/the/session/files",
  "chat_tool": "~/path/to/the/data/of/the/chat/app",
  "pictures": ["~/work/drawings", "$HOME/work/films"],
  "tickets": ["~/work/tickets"],
  "pages": ["~/work/roadmaps"],
  "roadmaps": ["~/work/roadmap", "~/work/garden/roadmap"],
  "project_roadmaps": {"garden": "~/work/garden/roadmap/index.html"},
  "linked_files": "~/work/roadmap/linked-files.json"
}
```

`sessions` is the folder that has a folder for each project. The agents write their session files in those, one `.jsonl` file per session. Give the folder above the projects, because the wall stays empty with the folder of only one. `chat_tool` is the data folder of the chat app. We take the projects from it, and the title and the state of each thread. The wall only reads those two. It shows pictures and films only from the folders under `pictures`.

`tickets` has the folders where your tickets are, and you can leave it out if you have none. A ticket is a small `.md` or `.txt` file with one line per field, and the wall reads these five:

```
entry: Dig bed 4
thread: Dig bed 4
state: in progress
roadmap: /home/ana/work/roadmaps/garden.html
pull request: none
```

`thread` is the title of the thread in the chat app, and it has to be the same, word for word. `state` is one of not started, in progress, ready for review, ready to deploy and completed. A roadmap only opens when it's a page inside the folders of `tickets` or `pages`. A pull request has to be a plain `https` address.

`roadmaps` has the folders of your roadmap pages. The `index.html` in the first one is the central page. `project_roadmaps` says which page belongs to which project, by the name of the project on the wall. That page has to be in one of the folders of `roadmaps`, or the central page opens in its place. The wall gives the `.html` pages of all these folders just as they are, so the links between them work. It doesn't hide lines there as it does on the cards, so keep passwords out of them. A page can also link to pictures and films, and they open when they're in the folders of `pictures`. Any other link says that the wall doesn't open the file.

`linked_files` is a list of more files that the roadmaps link to. It's a JSON list of full paths, and whoever makes the roadmaps writes it. A file on the list opens whatever its kind. When it's a page, the pictures, films, styles, scripts and fonts in its folder open too, and those in the folders under it. The wall reads the list at every request, so a new link works at once. A file has the same address as on the roadmap, and one outside the folder of the roadmaps has its full path as its address. When you open a listed page, the wall puts a random word in front of its address, such as `/~3f0c.../roadmap/post/index.html`. Only the page's own files get that word, so another website can't use the page's scripts or fonts. The word changes when the wall starts again, and an address with an old word still leads to the page.

Some files never open, listed or not. Those are the ones with a secret word in their name or in a folder of their path, such as `.env`, `clientSecret.json`, `token`, `passwords.txt` or a key file, and the owner's own words: `decided.md`, `approved.md` and every name that begins with `owner-words`. The wall only looks at the names. It doesn't hide lines inside a listed file, so keep passwords out of them.

If you want to give an agent a name of your own, write its thread id, a tab and the name on one line of `names.tsv`. Git leaves that file out too.

## Start it

```
node wall.js serve
```

Then open http://127.0.0.1:8790/. Only this machine can open it.

## Run the tests

```
node --test
```

We made up the agents and the lines in the tests, and every password and key in them too.

## What it never shows

- What a tool answered, the content of a file an agent read, the commands it ran, and what it was thinking.
- A line that looks like it has a password, a key, a token or a login. We hide the whole line and leave a note in its place.
- A file whose path names a secrets folder, an environment file, a token or a key file, even when it ends like a picture.
- Any other kind of file, and any picture or film outside your folders.

We can miss a password made of ordinary words when nothing in its sentence says that it is one, so keep the page on your own screen.

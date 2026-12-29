# Agents wall

A page on your own machine that shows every agent at work. Each thread has a title, and under it the cards of its agents stand side by side: the one that leads first, then its helpers, then theirs. When a line is full, the cards go on in the next one.

A card holds the last things its agent wrote and the pictures and films it made or looked at, newest at the bottom. It grows under the pointer, and one click opens the thread in the chat app. Only the agents at work show at first. A button in each thread brings back the ones that have finished, and a list at the side holds the threads where nobody works any more.

The wall shows one project at a time. The row at the top has every project of the chat app that has agents, with how many are at work in each, and one click changes to it. Each project has its own address, such as http://127.0.0.1:8790/?project=garden, so you can keep one per project. When you open the wall with no project in the address, it shows the last one you opened.

## Before the first start

The wall runs on Linux inside Windows, with Node 24.2 or newer and no package to install. ImageMagick (`convert`) and `ffmpeg` make the small pictures.

It has to know your folders. Write them in a file called `settings.json` beside `wall.js`. Git leaves that file out.

```json
{
  "sessions": "~/path/to/the/session/files",
  "chat_tool": "~/path/to/the/data/of/the/chat/app",
  "pictures": ["~/work/drawings", "$HOME/work/films"]
}
```

`sessions` is the folder that holds a folder for each project, and in each of those the agents write one `.jsonl` file per session. Give the folder above the projects, because with the folder of one project the wall stays empty. `chat_tool` is the data folder of the chat app, which gives the projects and the title and the state of each thread. The wall only reads them. Pictures and films are shown only from the folders under `pictures`.

To give an agent a name of your own, write its thread id, a tab and the name on one line of `names.tsv`. Git leaves that file out too.

## Start it

```
node wall.js serve
```

Then open http://127.0.0.1:8790/. Only this machine can open it.

## Run the tests

```
node --test
```

The agents and the lines in the tests are invented, and so is every password and key.

## What it never shows

- What a tool answered, the content of a file an agent read, the commands it ran, and what it was thinking.
- A line that looks like it holds a password, a key, a token or a login. The whole line is hidden, and a note stands in its place.
- A file whose path names a secrets folder, an environment file, a token or a key file, even when it ends like a picture.
- Any other kind of file, and any picture or film outside your folders.

A password made of ordinary words can still show when nothing in its sentence says that it is one, so keep the page on your own screen.

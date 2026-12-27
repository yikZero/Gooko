# Assistants with a GitHub account of their own

Assistants use the GitHub sign-in of the computer Gooko runs on (`gh auth login`), so what they push, open and answer
looks like you did it. With a GitHub App of your own they act as `<app>[bot]` instead: branches, pull requests, comments
and review replies come from it, and commits name it as their author. You can then review and approve what they open.

It is optional and yours alone. Gooko ships with no App; without one nothing changes.

## Set it up

1. [Create a GitHub App](https://github.com/settings/apps/new). Any free name and homepage will do. Turn **Webhook → Active**
   off, and leave everything not listed here empty. Repository permissions:
   - read and write: **Contents**, **Pull requests**, **Issues**, **Workflows** (without it a branch that changes
     `.github/workflows` cannot be pushed)
   - read: **Checks**, **Commit statuses**, **Actions** (read and write, if assistants should also re-run failed jobs)
2. On the App's page choose **Generate a private key**. The browser downloads a `.pem` file.
3. Choose **Install App** and pick the repositories.
4. Get the `.pem` file onto the computer Gooko runs on. In Terminal there (not over SSH on a Mac: the login Keychain
   is closed to it):

   ```bash
   node src/cli.ts github-app setup --id <App ID> --key ~/Downloads/<name>.pem   # gooko-server github-app … in the package
   ```

   It tries the key with GitHub, says where the App is installed and which permissions it lacks, and saves the key sealed
   in the vault. Delete the `.pem` file then.

Conversations use the App from their next start. `github-app status` looks again where it is installed (System status in
Settings → Updates & about shows it too), and `github-app remove` goes back to your own sign-in. Installing the App on another repository needs nothing more: Gooko looks again
when a conversation starts, at most every ten minutes. Git 2.36 or later is needed.

## Who acts where

| | |
|---|---|
| Your assistants, sessions and routines, in a repository the App is installed on | the App |
| The same, in any other repository, and what is about an account (`gh auth status`, `gh api user`, `gh search`) | your own sign-in |
| Everyone else who uses this Gooko | as before; `--user <id>` sets up an App for one of them |
| What you do yourself: the merge button, your Terminal, Gooko's own look at a pull request | your own sign-in |
| Integrations (MCP), such as GitHub's own server | the sign-in set up there |

A command never falls back to your sign-in because the App failed: when GitHub refuses the key or a permission, it
fails and says so. While Gooko follows a pull request the App opened, your own comments and reviews on GitHub reach
the session as feedback, like anyone's.

## How it works

- `github-app setup` seals the key in `~/.gooko/server/secrets.vault.json`, which no agent's `secret-get` reads. As with
  every secret, an agent has the full shell of the same account: this keeps the key out of files, logs and
  conversations, not away from someone set on finding it.
- For each command Gooko asks GitHub for a token of **one repository**, valid for an hour, and keeps it sealed until
  ten minutes before its end. It is given to that `git` or `gh` alone and is not in an agent's environment.
- An agent's `PATH` starts with a small `gh` that works out which repository a command is about and starts the real one.
  `git` gets settings of its own through `GIT_CONFIG_COUNT`, which apply only in a checkout with a remote on the App's
  list: the author, HTTPS in place of your SSH key, and a credential helper for these addresses. Your own `~/.gitconfig`
  and the repository's are not touched.
- The code is `src/github-app/`; what it writes is in `~/.gooko/server/github-app/<person>/`.

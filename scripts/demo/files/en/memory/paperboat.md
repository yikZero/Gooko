# Paperboat

- Paperboat is a small trip planner for couples and friends; Alice builds it alone and ships on Fridays.
- 2.0 focuses on offline maps, account-free trip sharing, fast local search, and dark mode on shared links.
- Shared real-time editing stays out of 2.0: it needs accounts and nobody in the beta asked for it.
- Self-hosted vector tiles (~$20/month at 5,000 people) beat pay-per-tile hosting for offline downloads.
- Safari gotcha: never call `window.open` after an `await`; download files via an anchor click instead.

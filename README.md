<div align="center">

# Seat Watch

**Watches a sold-out show and tells you the moment the seats you want open up.**

![Python](https://img.shields.io/badge/Python-3776AB?style=flat-square&logo=python&logoColor=white) ![Chrome extension](https://img.shields.io/badge/Chrome%20extension-4285F4?style=flat-square&logo=googlechrome&logoColor=white)

<img src="docs/screenshot.jpg" width="860" alt="Seat Watch">

</div>

The show is sold out. People cancel. Seat Watch keeps an eye on the seat map and tells you the moment the seats you want open up.

## How it works
```
seat page open in your Chrome -> extension reads the map -> Seat Watch compares -> alert on your Mac or phone
```
- **You say which seats matter.** It ignores the rest.
- **It reads the page you already have open.** It has no login of yours, and it never books or pays.
- **Alerts on your phone** through your own Telegram bot, if you connect one.
- **A watchdog** tells you if the page or the extension stops responding, so silence never fools you.

## Quick start
```bash
git clone https://github.com/jkernel2711/seat-watch.git
cd seat-watch
python3 app/server.py
```
Open http://127.0.0.1:7990.

On a Mac you can double-click **`OPEN.command`** instead. Needs Python 3 and Chrome.

## Set up
1. In Chrome, open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and pick the `extension` folder.
2. Add a show, and keep its seat page open in Chrome.
3. For phone alerts, connect a Telegram bot under **Backstage**.

Your shows and bot token are saved in `data/` on your computer, which Git ignores.

## Inside
`app/engine.py` matches seats and decides when to alert, `app/notify.py` sends the alerts, `extension/` reads the page and `web/` is the dashboard.

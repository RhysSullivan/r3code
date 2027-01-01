# Direct push to iPhones

A server can alert iPhones through Apple by itself, without T3 Connect or anyone else in between. It only works for an app whose signing team has a push key you hold, so the App Store build cannot be reached this way.

Phones register over the connection they already have. The server then sends an alert for what comes into Notifications, and nothing for progress. The text is the title an agent wrote, what it needs from the user, if anything, and the project's name, because Apple passes it on: never the message, and for a private group chat not even its name.

When it does so follows [`planAlerts.ts`](../../apps/server/src/push/planAlerts.ts), which is one pure function, so real notifications can be replayed through it. Clients report clicks, keys, scrolls and touches, not open windows or a moving cursor, and which messages were in view right after them. A visit of a chat says nothing: it can have been open for seconds, with the question a hundred messages further up. Every guess about the user errs on telling them.

## Which device

One device gets each alert: the one the user last did something on in T3 Code.

- **A computer.** The server offers the alert to exactly the window that was used last (`subscribeAlertOffers`), and that window takes it (`/api/notifications/take`) before it shows anything. If it doesn't within 5 seconds, because it is asleep, closed, hidden or out of reach, the phone gets the alert, and the window is refused it from then on.
- **Left the computer.** What a window showed and the user hasn't seen goes to the phone 3 minutes after they last did something there, or after 1 minute if it waits for them. It goes at once when they use the phone. The times are in `planAlerts.ts`, with what they were chosen from.
- **Several phones.** Only the one used last is alerted. A new one counts as used, and gets what the one it replaced was still owed.

An agent in the user's own browser works in tabs that are not in front, and one on a server uses headless Chrome. Neither counts as the user.

## Set up a server

1. Copy [`apns-token.mjs`](../../scripts/apns-token.mjs) out of the checkout, so that it stays when the checkout goes.
2. Write `direct-push.json` into the server's state folder (`~/.t3/userdata`), readable by its user alone:

   ```json
   {
     "topic": "<bundle id of the app>",
     "tokenCommand": ["<secret manager>", "run", "...", "--", "node", "<path>/apns-token.mjs"]
   }
   ```

   The command gets `APNS_TEAM_ID`, `APNS_KEY_ID` and `APNS_PRIVATE_KEY` from your secret manager and prints a token that lasts an hour. That way the key is never in the server's memory or environment, which its agents could read.

If the same team signs a second app of yours, name it in `preferredTopics`, the best one first. Each phone's alerts go to the best of its apps that can get them, and to the app of `topic` only without any other:

```json
{ "topic": "<today's app>", "preferredTopics": ["<the new app>"], "tokenCommand": ["..."] }
```

The file is read each time, so no restart is needed. Phones register the next time T3 Code is opened on them. Delete the file to stop.

## Two apps on one phone

Both apps register, each with its own address, and both name the phone (`identifierForVendor`, the same for all apps of a team). The order in `direct-push.json` decides which one is alerted, never which one was used last. When Apple says that the better app is gone, it takes back its registration or Apple refuses its address, the other one gets the same alert at once, and also what was still open in an app that is gone.

- "Done with" goes to both, and an alert that moves to one app leaves the other.
- When nobody knows whether an app got a question, that same app is asked once more, not the other one.
- Quiet hours are one setting of the server (`phoneQuietHours`, `null` for never), which both apps show and change.
- An app that does not name its phone counts as a phone of its own.
- Apple can answer `200` for a while after an app was deleted. What is sent in that time shows up nowhere until Apple says that the app is gone. Then what is still open is told again in the other one.

## Check it

The server logs `Sent an alert to a phone` with Apple's answer. `200` means that Apple took it. When T3 Code is next opened, the phone says which alerts it still shows, logged as `A phone shows these alerts` with the same ids: only that proves they arrived.

Each notification has a line `Phone alert decision` with what was decided and why, also for those that made no alert. `wait` lines say until when.

What was sent is written down before it goes, so a restart never alerts twice. A send that may have reached Apple is therefore not repeated. While Apple or the key is out of reach, the server tries again for a day.

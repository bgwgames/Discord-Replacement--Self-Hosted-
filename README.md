# Relay

Relay is a desktop chat client for a centrally hosted Relay service. **Junctions** are communities created by members on that service. Accounts are shared across Junctions on the same Relay service. Each account can have one live desktop client at a time.

## Run locally

Install Node.js 24 or newer. From the project directory, run:

    npm ci
    npm start

In a second terminal:

    npm run client

Create a Relay account and then create a Junction. A Junction owner can get an invite code from **Invite people**. A second account can join with that code and exchange messages while both clients are connected. To run two instances on the same computer for development, set **RELAY_PROFILE** to a different name before running each instance. The desktop client requires the OS credential store.

## Host the Relay service on Render

The Render Blueprint runs the server from the repository's Dockerfile on the Free plan. A Neon Postgres database keeps account, session, and Junction metadata across Render restarts. Messages, attachments, and private keys remain on the devices.

1. In [Neon](https://console.neon.tech/), create a Free project named **relay**. Use the **Connect** dialog to copy the Postgres connection string. Use a region near your Render service where possible. For a Neon connection, use `sslmode=verify-full` in the URL in place of `sslmode=require` and leave the rest of the URL intact.
2. Commit and push the Render configuration and storage changes to **master** from GitKraken. Wait for the **Relay server** check to pass.
3. In the [Render Dashboard](https://dashboard.render.com/), select **New → Blueprint**, authorize the GitHub repository, and select **master**. Render reads `render.yaml` from the root of the repository.
4. Paste the connection string into the **DATABASE_URL** secret field and deploy. Keep this value in Render's environment settings. The service creates its metadata table on startup. It requires the database on Render to avoid creating accounts in temporary storage.
5. Once the service is **Live**, open its HTTPS address with `/api/info` appended. It should return `{"name":"Relay","protocol":2}`. Enter the base HTTPS address in the desktop client's **Relay server** settings. Create two test accounts, join a Junction, and exchange a message. After a Render redeploy, check that those accounts and the Junction still exist.

Render automatically deploys future commits to **master** after the GitHub checks pass. Render Free spins down after inactivity. If desktop sign-in fails while it wakes up, open the health URL in a browser and retry sign-in once it responds. Existing local Relay accounts and Junctions belong to their original server. A new hosted database starts empty.

## Host the Relay service yourself

    docker build -t relay-service .
    docker run --rm --name relay -p 127.0.0.1:3000:3000 -v relay-data:/app/data relay-service

Put a production service behind HTTPS. Configure the reverse proxy to stream POST **/api/events** responses without buffering, permit bodies up to 16 MiB, and avoid logging message routes, request bodies, or authorization headers. Use a single process for each data directory. Back up the account and Junction metadata directory. Set **RELAY_SERVER_URL** when launching the desktop client to prefill the official service address. Remote origins must use HTTPS. There is no public Relay endpoint configured in this repository.

To enable voice across different networks, configure **ICE_SERVERS** as a JSON array of STUN or TURN entries. TURN credentials in this configuration are visible to authenticated Junction members. WebRTC carries voice and screen media, and libsignal encrypts the call setup, including the WebRTC fingerprints.

## What is stored

- **Relay service disk** holds account profiles, password hashes, session token hashes, and Junction records, including membership, channels, and invites.
- **Relay service memory** holds live presence, voice participation, public Signal bundles, and encrypted frames while forwarding them. There is no message backlog, ciphertext archive, attachment store, or server-side search history. The service can see delivery metadata, including the sender, recipient, Junction, and channel.
- **Each device** keeps its own message and attachment history, local pins, private keys, session state, and verified contact safety numbers. Local SQLite records are encrypted using AES-GCM, with the database key protected by the OS credential store. Other devices and Relay cannot restore this history. Search and history use the local copy.

Messages and attachments are encrypted per recipient using Signal's native libsignal, with PQXDH setup and ratcheted pairwise sessions. Junction channels send one separately encrypted copy per connected member. The desktop client pins the first authenticated Signal identity it encounters for a contact. Verify the matching safety number through a separate trusted channel to authenticate first contact. Relay blocks subsequent delivery to a changed identity. Contact identity replacement and multi-device synchronization are not implemented.

Offline recipients miss new messages and message edits. Authors can request deletion on connected recipients' devices. A recipient who misses the request can still have a copy. Pins are local. Clearing local device data removes access to that device's history and identity. Previous Relay versions used plaintext server history. The new service uses a separate data location and does not read or migrate legacy history. Treat any old deployment data and backups accordingly.

Run **npm test** to verify encrypted transport, Junction authorization, and local persistence. Set **TEST_DATABASE_URL** to a disposable PostgreSQL database to run the same test against Postgres. GitHub Actions tests both backends.


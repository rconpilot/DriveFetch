# Privacy Policy — DriveFetch

Last updated: December 30, 2026

DriveFetch saves files from the web directly into the user's own Google Drive, without downloading them to the user's device first. It runs on a public server that anyone can use; each user connects their own Google Drive.

## What DriveFetch accesses

- DriveFetch asks for the Google `drive.file` scope only. It can access only the files it creates itself in your Google Drive. It cannot see, read, or modify any other files in your Drive.
- When you connect your Drive, the DriveFetch server stores your Google refresh token so it can upload files on your behalf, your account email (to show which account is connected), and a hashed personal API key that your browser extension uses to talk to the server. The extension itself stores only that API key.

## How your data is handled

- Files you save pass through the DriveFetch server in chunks during the transfer and are uploaded straight to your Google Drive. They are not kept on the server after the transfer finishes.
- The server keeps a record of your transfer jobs (file name, size, source URL, and status) so you can see their progress. Only you can see your jobs; other users cannot access them.
- DriveFetch does not sell, share, or disclose your data to third parties, and it does not use your data for advertising or analytics.

## Revoking access and deleting your data

- Click **Disconnect** in the extension settings: the server revokes its Google access token and deletes your account record and job history from the server.
- You can also remove DriveFetch's access at any time at https://myaccount.google.com/permissions — this immediately stops the server from accessing your Drive.

## Contact

Questions about this policy can be opened as an issue in this repository.

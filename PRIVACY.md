# Privacy Policy — DriveFetch

Last updated: December 6, 2026

DriveFetch is a personal tool that saves files from the web directly into the user's own Google Drive, without downloading them to the user's device first.

## What DriveFetch accesses

- DriveFetch asks for the Google `drive.file` scope only. It can access only the files it creates itself in your Google Drive. It cannot see, read, or modify any other files in your Drive.
- When you connect your Drive, the DriveFetch server stores your Google refresh token so it can upload files on your behalf, and a hashed personal API key that your browser extension uses to talk to the server.

## How your data is handled

- Files you save pass through the DriveFetch server in chunks during the transfer and are uploaded straight to your Google Drive. They are not kept on the server after the transfer finishes.
- DriveFetch does not sell, share, or disclose your data to third parties, and it does not use your data for advertising or analytics.
- The server keeps a record of your transfer jobs (file name, size, and status) so you can see their progress.

## Revoking access

You can disconnect DriveFetch at any time by removing its access at https://myaccount.google.com/permissions — this immediately stops the server from accessing your Drive.

## Contact

Questions about this policy can be opened as an issue in this repository.

// Minimal standalone host for testing. In production mount parcelApi() inside your existing dashboard server.
const express = require('express');
const parcelApi = require('./parcel-api');
const app = express();
app.use(express.json());
app.use('/api', parcelApi({ requireOwner: (req, res, next) => next() }));   // TODO: your login middleware
app.listen(process.env.PORT || 3000, () => console.log('parcel api on :' + (process.env.PORT || 3000)));

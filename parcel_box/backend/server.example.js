// Local device-API smoke-test host. Production should mount this router behind real owner authentication.
const express = require('express');
const parcelApi = require('./parcel-api');
const app = express();
app.use(express.json());
app.use('/api', parcelApi());
const port = process.env.PORT || 3000;
app.listen(port, '127.0.0.1', () => console.log('parcel api on 127.0.0.1:' + port));

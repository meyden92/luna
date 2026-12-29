# The browser takes a 3D model's Thumbnail

The Thumbnail of a 3D model is a picture the browser takes of its own 3D view:
the uploader's right after a web upload, or the owner's when they first open the
file in the Preview. The server only accepts, checks and stores it. An image's
Thumbnail is still made on the server.

The server has no way to render 3D. Giving it one means a headless browser or a
software renderer in the image, plus a queue and memory for models of up to
90 MB, for a picture the User's browser can already draw.

The price is that a 3D model uploaded through ShareX, or saved from the Studio,
has no Thumbnail, and its link no preview picture, until its owner opens it. And
the picture comes from a client, so it could show something other than the model.
It therefore passes the same moderation check as an uploaded image, is encoded
again on the server, and is only accepted from the owner while the file has none.

Showing no picture at all was rejected, since a grid of identical icons does not
help a User find a model. So was live 3D on the cards: browsers allow only a
few 3D views at a time.

_Decided 2026-12-29 · Dennis_

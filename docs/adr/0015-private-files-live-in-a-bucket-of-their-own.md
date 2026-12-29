# Private files live in a bucket of their own

Private and deleted files are stored in a second bucket that allows no public
access. Making a file private, deleting it and a moderation decision move its
objects there; making it public or restoring it moves them back under the same
address, so a shared link works again. The browser of the owner reads a private
file through a redirect to a signed link that lasts fifteen minutes.

With one bucket, a private object is protected only by its own permissions
(ACL). The bucket is public because the CDN serves it, and providers such as
Cloudflare R2 and RustFS ignore ACLs, so on those every object would be public
to whoever knows its address.

Two alternatives were rejected. One private bucket behind signed links would
have put every public link, embeds included, through the app and lost the CDN.
A secret, changing name for private objects would have kept one bucket, but the
address would still be the only protection.

The second bucket is optional: an instance without one keeps working on ACLs,
and its admin area says so. Each file records which bucket holds it, so a file
stored before the switch stays reachable until the task moves it.

Copies outside the storage are out of reach: a CDN or browser that cached a
public file may show it until its cache runs out, up to a year, after the file
turned private. Purging the CDN is the operator's to do. Studio Outputs not yet
saved to Files stay in the main bucket, under unguessable names, until they expire.

_Decided 2026-12-29 · Dennis_

# LunaShare

A self-hosted file sharing and upload service. This glossary fixes the vocabulary
the codebase and its issues use; it deliberately contains no implementation detail.

## Identity

**User**:
The durable identity that owns everything in LunaShare — files, folders, tokens,
group memberships and quota. Survives any change to how its owner proves who they are.
_Avoid_: Account, profile

**Account**:
A single way one User can prove they are that User. A User may hold several at
once (an OAuth link, a password) and losing one changes nothing a User owns.
_Avoid_: Login, identity, credential record

**Username**:
The public handle a User signs in with, unique and matched case-insensitively.
Distinct from the User's display name, which is free text and need not be unique.
_Avoid_: Handle, login, nick

**Token**:
A long-lived secret key that authenticates an upload client (ShareX and similar)
as a User without a session. Never a way for a human to sign in.
_Avoid_: API key, access token

**Display name**:
The free-text name shown to other people for a User. Need not be unique and
carries no authentication meaning.
_Avoid_: Name, nickname, title

**Avatar**:
The image shown for a User, chosen by that User. Not one of their shares: it is
invisible to the file manager and costs nothing against their storage quota.
_Avoid_: Profile picture, image, pfp

## Presentation

**Appearance**:
The User's choice between the light and dark rendering of the app, or to follow
the operating system. The only kind of "theme" LunaShare has.
_Avoid_: Theme, colour theme, skin

**Design token**:
One named value on the shared visual scale (a colour role, a spacing step, a
type size, a radius) that every part of the UI reads from instead of choosing
its own. Unrelated to a Token, which is an upload credential.
_Avoid_: Token, variable, CSS variable

## Workspace

**Files**:
The screen where a User finds their own files and copies one. Named for what it
holds rather than for being the landing page; its route is still `/dashboard`.
_Avoid_: Dashboard, gallery, home

**Scope**:
Which files Files is showing: all of them, the ones in no folder, or one folder's.
"No folder" is an answer, not the absence of one, which is why it is not simply a
nullable folder.
_Avoid_: Filter, view, folder selection

**Preview**:
The full-screen view of one file, with the image, video or 3D model on a stage
and its details beside it. The thumbnail grows into it and back.
_Avoid_: Lightbox, modal, viewer

**Thumbnail**:
The small still picture of an image or a 3D model that Files shows on its cards.
An image gets one when it is stored and shows itself while it has none. A 3D
model gets one when it is uploaded in the browser, or else when its owner first
opens it in the Preview, and shows an icon until then. The Preview's stage always
shows the original.
_Avoid_: Rendition, preview image

**3D model**:
A file holding a three-dimensional object that people can turn around in the
browser, uploaded by a User or saved from an Output. Always written with "3D":
a bare Model is an AI model in the Studio.
_Avoid_: Model, mesh, GLB, object

**Snippet**:
A piece of text or code a User saves and shares by link. The code calls the table
and its routes `bin`, which is history, not vocabulary.
_Avoid_: Bin, paste, gist

**Automation**:
A rule that runs on a User's files by itself — sorting, tagging or hiding them
when something happens. Read as a sentence, stored as a chain of steps.
_Avoid_: Flow, workflow, rule engine

**Run**:
One time an Automation acted on files: how it ended and what each of its steps
did, including the answer to every Question. Unrelated to a Generation.
_Avoid_: Execution, flow run, log

**Question**:
A yes-or-no question a User writes in their own words for an Automation to put
to a file. A file passes only on a yes.
_Avoid_: AI condition, prompt, check

**Analysis**:
What the Assistant learned from looking at one image: a description, the text in it,
the tags it gave the file and, when the file's name said nothing and the admin
lets it, a title. An image has at most one, replaced when
the User has it analysed again. An image private at upload has none until the
User asks for one.
_Avoid_: AI description, caption, OCR, scan

**Original name**:
The filename a file arrived with, kept once an Analysis has replaced its title
so the User can take it back. Only a name that said nothing is ever replaced.
_Avoid_: Filename, old title

## Downloads

**Download**:
A short-lived job, belonging to one User, that turns a link to a post on a Source
into the one or more videos in that post, which the User saves to their device.
A Download never includes a post's photos. It is never stored as one of
their files and expires a set time after it is ready (an hour unless an admin
changes it under Settings → Limits). Saving one of a User's own files
is "downloading a file", a verb, never "a Download".
_Avoid_: Grab, fetch, import, rip

**Source**:
A third-party website LunaShare can make a Download from, such as Instagram.
_Avoid_: Provider, platform, host, site

**Source session**:
The signed-in session with one Source that LunaShare uses for every Download from
it, set by an admin. Optional: without one, Downloads from that Source run
logged out and some posts fail.
_Avoid_: Cookies, login, credentials

## Studio

**Studio**:
The screen where a User makes images, video, audio or 3D models with AI, and
the admin setup behind it. An instance without a fal key has no Studio at all.
_Avoid_: AI, Generate, AI generator

**Category**:
One thing a User can set out to do in the Studio, such as "Create video",
defined by an admin. It groups Models and Templates, and each of them sits in
exactly one. Unrelated to the background tasks admins schedule.
_Avoid_: Task, Tool, tab

**Model**:
One AI model as an admin offers it to Users: the fal endpoint it calls and how
its Fields are set up. One endpoint can back several Models with different
settings, so a Model is a curated configuration, not what fal runs.
_Avoid_: Endpoint, Engine

**Field**:
One input a Model accepts, as the admin set it up: shown to the User, fixed to
a value, or left to fal's default. A Model cannot fix a file input; a Template
can, to its reference images. *Save as Template* drops the files entered.
Distinct from a Variable, which only a Template has.
_Avoid_: Parameter, input, option, setting

**Template**:
A Model with its Fields fixed and its prompt written by an admin, so the User
only answers a few Variables. Sits in a Category beside the Models.
_Avoid_: Recipe, Preset

**Reference image**:
An image a Template sends with every Generation, uploaded by the admin. A file
input's slots hold reference images and file Variables in the order the admin
set, since a prompt names images by position.
_Avoid_: Fixed file, preset image

**Variable**:
A blank in a Template's fixed text that the User fills in, such as a style
choice or a photo. Written inline in that text, never managed on its own.
Unrelated to a Design token.
_Avoid_: Placeholder, global variable, parameter

**Generation**:
One run of a Model or Template for one User: what they entered, what it cost
and how it ended. It keeps running when the browser closes, and its history
entry outlives its Outputs.
_Avoid_: Job, Prediction, Run, request

**Output**:
One file a Generation produced: an image, a video, an audio clip or a 3D model.
It expires after the Output lifetime (seven days unless an admin changes it under
Settings → Studio) unless the User saves it to Files, where it becomes
one of their files.
_Avoid_: Result, Asset

**Budget**:
The most a User may spend on Generations in one calendar month, in US dollars.
An admin sets a default for everyone and exceptions per User, unlimited
included. Unrelated to the storage quota.
_Avoid_: Credits, quota, allowance, limit

## Assistant

**Assistant**:
The part of LunaShare that analyses images, answers Questions and writes an
Automation from a sentence. It never converses: a User cannot chat with it. An
instance has no Assistant at all until an admin has given it a key and chosen
a Spending cap.
_Avoid_: AI, Claude, bot, chat

**Spending cap**:
The most the Assistant may spend in one calendar month across the whole
instance, in US dollars. An admin must choose an amount or, deliberately, none.
Once reached, the Assistant rests until the month turns. Unrelated to a Budget,
which is per User and only the Studio's.
_Avoid_: Budget, limit, quota, allowance

## Operations

**Vault**:
Deployment settings and secrets an admin keeps in the admin area instead of the
environment: the S3 connection, the CDN URL, fal keys, signing secrets and proxy
settings. Stored encrypted with the master key; a secret is never shown again
once saved. A value set in the environment under the same name wins.
_Avoid_: Secrets store, config, settings

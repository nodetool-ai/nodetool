---
layout: page
title: "Sharing Workflows and Documents"
permalink: /workflow-sharing
description: "Share a workflow or document with collaborators through view, edit, or public links, and manage who has access."
---

A share link carries a permission level, and opening it gives the visitor that level of access. Only the owner can create links or change access. Storyboards, scripts, timelines, sketches, apps, and JS scripts share the same way (see [Other documents](#other-documents)). View and edit links need user accounts, and [guest links](#guest-links) do not. See [Who can share](#who-can-share).

## Who can share

> View and edit links require a hosted or multi-user server where each person signs in with their own account. On a single-user local install, use [guest links](#guest-links).
{: .callout-note}

Opening a share link requires being signed in to the server. The exceptions are a workflow's public link, a storyboard's review link and a guest link, which anyone can open without an account. For setting up accounts, see [Authentication](authentication.md) and [Supabase Deployment](supabase-deployment.md).

## Permission levels

There are three kinds of link.

| Link | Who can open it | What it grants |
|------|-----------------|----------------|
| **Can view** | Anyone signed in to the server | Viewer access to the workflow |
| **Can edit** | Anyone signed in to the server | Editor access to the workflow, including version history |
| **Public view** | Anyone, without an account | A read-only page showing the workflow. Grants no access to your account or workflows |

A viewer can open the workflow. An editor can also save changes and see its version history. Only the owner can open the share dialog, create or revoke links, change roles, and remove people.

## Create a link

1. Open the workflow in the editor and choose **Share Workflow…** from the command menu, or click the share button on the workflow's row in the **Documents** panel.
2. In the **Share "workflow name"** dialog, click **Copy view link**, **Copy edit link**, or **Copy public link**.

The link is copied to your clipboard. If the browser blocks clipboard access, NodeTool tells you the link was created, and you can copy it from the **Active links** list in the dialog.

Each role has one active link per workflow. Clicking the same button again returns the existing link instead of making a new one.

Send the copied link to the person you want to share with.

## Invite people by name

On a server that uses single sign-on, the share dialog has an **Invite people** field under **People with access**. Type at least two characters of a person's name or email, pick them from the list, choose **Can view** or **Can edit**, and click **Invite**. They get access at once and see the workflow under **Shared with me**. No link is needed. Inviting someone who already has access changes their role.

The list shows only active accounts on the server, and never you. Inviting needs the **Create share links** permission, which an admin can block. See [Permissions](authentication.md#permissions).

## Revoke a link

Every active link appears under **Active links** with a role label, a copy button, and **Revoke**.

Revoking a link stops anyone from using it again. For a view or edit link, people who already joined keep their access and stay listed under **People with access**. To take their access away, remove them as described below. For a public link, revoking stops the public page and copying.

## People with access

After someone opens a view or edit link or is invited by name, they appear under **People with access**. Each row shows their name and email, a role selector, and a remove button. A person with no name on record is shown by email or user ID.

- Change the selector between **Can view** and **Can edit** to change their role.
- Click the remove button (tooltip **Remove access**) to take their access away.

Until someone redeems a link, the list shows **No collaborators yet**. If you open your own link, nothing changes, because you are already the owner.

A collaborator can also remove themselves from a workflow they were given access to.

## Accept a share link

Opening a view or edit link takes you to a page that says "Opening shared workflow…". NodeTool adds you as a collaborator with the link's role and sends you to the workflow in the editor.

If the link is invalid or revoked, you see "This share link is invalid or has been revoked. Ask the workflow owner for a new one." with a **Go to editor** button. Public links cannot be accepted this way, since they do not grant access.

## Public links

A public link opens a read-only page showing the workflow's graph, name, and description. It needs no account and shows nothing about the owner. A signed-in visitor sees **Duplicate to my workflows**, which copies the workflow into their own account as a new private workflow. A visitor who is not signed in sees **Sign in to duplicate**. The original stays unchanged.

If the link has been revoked, the page shows "This workflow is not available".

## Other documents

Storyboards, scripts, timelines, sketches, apps and JS scripts use the same view and edit links and the same **People with access** list. Open the document and click **Share…** in the bar at the top.

These differences apply:

- There is no public link. A storyboard has a [review link](#storyboard-review-links) instead.
- Opening a link adds you as a collaborator and opens the document in the workspace, read-only for a viewer.
- A viewer can open the document and its version history. An editor can also save changes, create versions and restore them. Only the owner can delete the document, delete versions, publish an app, or manage its budget and deployment.
- A collaborator can open the owner's images, video and audio that the document refers to directly, and nothing else in the owner's library.

Deleting a document removes its links and everyone's access.

## Guest links

A guest link lets people without an account open a storyboard, script, timeline or sketch, and work on it with you. It works on a local install and on a server.

1. Open the document, click **Share…**, then click **Copy guest view link** or **Copy guest edit link**.
2. Send the copied `/guest/…` address.

The guest types a name and the document opens. You see each other's saved changes while the document is open. The guest appears under **People with access** with a **Guest** label, where you change their role or remove them. The same browser returns to the document without the name question for 30 days, or until the guest clicks **Leave**.

These limits apply:

- A guest cannot use the assistant, generate media, upload files, browse your library, or open another document. Buttons for these actions are visible and fail with a message.
- The image editor has no read-only mode. A guest with a view link can draw in a sketch, but nothing is saved.
- A guest's changes to a sketch are saved up to a document size of 10 MB. Above that, the page shows a warning and does not save.
- A role that you change, or a guest that you remove, takes effect on the server at once. The guest's page shows it within 30 seconds.
- A guest link and the view or edit link of the same role are one link. **Revoke** stops both.
- Apps, JS scripts and workflows have no guest link, because they run code on your account.

If the dialog says that the link works on this computer only, other people cannot reach your server yet. See [Let guests reach a local server](authentication.md#let-guests-reach-a-local-server).

## Storyboard review links

A review link plays a storyboard to anyone who has it, without an account. Use it to send a board to a client or collaborator who has no login on your server.

1. Open the storyboard's share dialog and click **Copy review link**.
2. Send the copied `/review/…` address.

The page shows one shot at a time in board order: the shot's clip, or its still when it has no clip, with its scene and shot number and its description. The reviewer pages with **Previous shot** and **Next shot**, the arrow keys, a swipe, or the filmstrip. **Autoplay** advances for them. Shots without a picture read "Not rendered yet".

The reviewer cannot change anything and sees nothing about the owner. The link reaches only the current still and clip of each shot. Earlier takes, prompts, notes, entities, and the rest of your library stay private. A shot that uses motion graphics shows its still without the graphics layer.

The page follows the board, so later edits appear the next time the link is opened. The link is listed under **Active links** as **Review link**. Click **Revoke** to stop it. The page then shows "This storyboard is not available". Minting a review link needs the same account permission as a workflow's public link.

Review links have no comments and no **Duplicate** action, and they exist for storyboards only.

## Shared with me

The **Documents** panel shows a **Shared with me** group listing the workflows and documents shared with your account, with your role on each. Click a row to open it. Documents whose owner deleted them are left out. 

## Related

- [Workflow Editor](workflow-editor.md)
- [Authentication](authentication.md)

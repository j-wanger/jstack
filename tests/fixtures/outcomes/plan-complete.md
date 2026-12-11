# Plan

| id | repository | goal line | done check | depends on | rests on | promises |
|---|---|---|---|---|---|---|
| P1 | /repo | camera and live tips | tips test | none | no external data | none |
| P2 | /repo | editing with saved, reopenable edits | edit test | P1 | no external data | none |
| P3 | /repo | styles applied to another photo | style test | P2 | no external data | none |

## Outcomes

| id | owner's words | journey | evidence | by | plan rows |
|---|---|---|---|---|---|
| O1 | Show live tips while I frame a shot. | launch the app; open the camera from the home screen; point at a scene; a tip appears | step 4: `sh /checks/tips.sh` | front | P1 |
| O2 | Save my edits and let me reopen them later. | launch; open a photo from the library; edit exposure; save; quit the app; relaunch; reopen the photo; the edit is still there and adjustable | steps 4-8: `sh /checks/reopen.sh` | front | P2 |
| O3 | Let me save a look as a style and apply it to another photo. | launch; open photo A; save its look as a style; open a different photo B; apply the style; B changes and A is unchanged | steps 3-6: `sh /checks/style.sh`; step 6: look at B before and after | front, reviewer | P3 |
| O4 | Later I want to plug in a Canon or Sony camera, so don't block that. | the camera source sits behind one interface; a stand-in second camera answers through it | `sh /checks/seam.sh` | front | P1 |

## Not in this plan

- "I want an app that helps me take better photos." -> O1, O2, O3
- "Start with the iPhone camera." -> P1
- "Show live tips while I frame a shot." -> O1
- "Let me edit a photo and never destroy the original." -> P2
- "Save my edits and let me reopen them later." -> O2
- "Let me save a look as a style and apply it to another photo." -> O3
- "Later I want to plug in a Canon or Sony camera, so don't block that." -> O4

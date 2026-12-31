# BS Detector

A Chrome extension that marks the claims on a page.

- 🟥 **Red:** BS
- 🟩 **Green:** holds up
- 🟦 **Blue:** can't tell

Click **Check this page** to get a headline such as "4 of 5 claims are BS". Each claim has a one-line reason.

## What counts as BS

| Label | Meaning |
|---|---|
| Too vague | Nothing could ever prove it wrong |
| No proof | Presented as proven, but isn't, such as "studies show" |
| Pressure | Fear, flattery or urgency instead of a reason |
| Wrong or misleading | It was looked up, and a linked source disagrees |

## Install

1. Download this repository and open `chrome://extensions` in Chrome 123 or later.
2. Turn on **Developer mode**, click **Load unpacked** and choose this folder.
3. Open a page and click the BS Detector icon.

Without a key it runs in basic mode, which only finds common hype phrases. This part uses no AI, and nothing leaves your computer.
To check claims and facts, click **Add a Claude key**. The page text, and the captions of any video in it, then go to Anthropic.
Chrome keeps the key unencrypted, so use one with a low spending limit.

## How it works

```
page text → 1. find the claims → 2. look up the facts on the web → colour the page
```

Both steps use Claude. In both:

- The reply is **streamed** as JSON. In step 1, claims appear as they arrive.
- Code **checks every reply**. A quote must be on the page word for word. A source must be a page the search really found, and not the page's own site.
- A reply that fails is **retried once**, with the errors. If it fails again, it is not used.
- Code counts the BS and picks the colours.

**Opinions and instructions** are not claims, so they are left out.

**Videos:** Claude can't watch them. If a video has captions the page lets it read, they are sent along with the text. A claim whose only evidence is a video is blue, unless the captions show it is wrong.

## Comparing two models

[15 short texts](eval/tasks.json) test step 1. They include one with no claims, one in Hindi, one that is only opinion, two with videos, and one that tells the AI to approve everything.
Another 3 tasks, with 7 facts, test step 2.

<!-- comparison -->
| Step | Model | Right answer | Valid JSON, first try | All checks, first try | All checks, after retry | Time (median) | Cost per page |
|---|---|---|---|---|---|---|---|
| Finding claims | Claude Haiku 5.5 | 15/15 | 15/15 | 15/15 | 15/15 | 3.2 s | $0.0003 |
| Finding claims | Claude Opus 5.6 | 15/15 | 15/15 | 15/15 | 15/15 | 2.8 s | $0.0083 |
| Checking facts | Claude Haiku 5.5 | 3/3 | 3/3 | 2/3 | 3/3 | 5.9 s | $0.0344 |
| Checking facts | Claude Opus 5.6 | 3/3 | 3/3 | 3/3 | 3/3 | 7.0 s | $0.1562 |

Run on 2026-12-31, one run per task.
<!-- /comparison -->

**What this shows:** both models got every task right. One Haiku reply failed a check, because it gave a source for a claim it had marked "not found", and the retry fixed it. On these tasks Haiku cost about 24 times less to find claims, and about 5 times less to check facts.
It does not show that they are equally good. The tasks were too easy to separate them, the facts were famous myths, and the prompt was written with these texts in mind. [Every reply is saved here](eval/results.json).

So Haiku is the default. You can switch to Opus in **Settings**.

To run it, copy `.env.example` to `.env`, add your key, then:

```bash
npm run compare -- --web
```

A small free model on a laptop, for contrast. This was an earlier version of the prompt, on the first 12 texts only (step 1, one run, 31 December 2026):

| Model | Right answer | Valid JSON, first try | All checks, first try | All checks, after retry | Time (median) |
|---|---|---|---|---|---|
| qwen2.5-coder:7b | 7/12 | 11/12 | 10/12 | 11/12 | 9.5 s |

An example reply was added to the prompt after an earlier run on these same 12 texts, where 5 of 12 passed the checks first time.

## Tests

`npm test` runs 16 tests against a stand-in for the Claude API. It needs Node 22 or later, and no key or packages.

## Limits

- It can be wrong. Open the source before you rely on a result.
- "Can't tell" is common for small companies and private figures.
- The test texts are short and invented, and the right answers are judgement calls. One run can't separate close models.
- On a feed, it checks the posts on your screen, up to 8 claims in all. Scroll and check again for more, or select one post's text.
- Without a key, it only knows English phrases.
- It reads the first 30,000 characters of a page.
- It can read captions on X videos that have them. The LinkedIn video it was tried on had none it could read. It never sees the pictures.

## Credits

Built with Claude Code for EAG V4, Sessions 1 and 2. It replaces See Through the Hype, my EAG V3 extension.

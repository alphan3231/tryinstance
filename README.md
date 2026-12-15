<div align="center">

<img src="https://github.com/user-attachments/assets/e2a5dbda-c023-4763-a264-f3e908f16389" alt="Instance Logo">

<p align="center" style="margin-top: 20px">
  <p align="center">
  The Open Source ManyChat Alternative, designed for AI.
  </p>
</p>

[Docs](https://tryinstance.vercel.app/docs) ·&nbsp; [Docker Quickstart](https://tryinstance.vercel.app/docs/docker) ·&nbsp; [API Reference](https://tryinstance.vercel.app/docs/api-reference/introduction) ·&nbsp; [MCP Server](https://tryinstance.vercel.app/docs/mcp/overview) ·&nbsp; [Pricing & Custom Hosting](https://tryinstance.vercel.app/pricing)

[![Next.js](https://img.shields.io/badge/Frontend-Next.js%2016-000000?logo=next.js)](apps/web/)
[![NestJS](https://img.shields.io/badge/Backend-NestJS%2011-E0234E?logo=nestjs)](apps/api/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![PostgreSQL](https://img.shields.io/badge/Database-PostgreSQL%2016-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![Redis](https://img.shields.io/badge/Queue-Redis%207%20%7C%20BullMQ-DC382D?logo=redis&logoColor=white)](https://redis.io/)
[![Turborepo](https://img.shields.io/badge/Monorepo-Turborepo-EF4444?logo=turborepo&logoColor=white)](https://turbo.build/)
[![Docker](https://img.shields.io/badge/Docker-Containers-2496ED?logo=docker&logoColor=white)](docker-compose.yml)
[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL--3.0-blue.svg)](LICENSE)

</div>

Turn every comment, Story mention, and DM into a real sales conversation. AI handles the replies, qualifies leads, and books calls while your team stays in control, all on your own server.

## <img src=".github/assets/icons/sparkles.svg" width="19" height="19" align="absmiddle" alt="" /> Features

### AI Sales Chat and Team Inbox

Turn your Instagram inbox into a real-time closing room where AI and your sales team work side by side. An AI sales rep answers product questions, handles objections from your playbook, shares booking calendars and payment links, and schedules automated follow-ups when a lead goes quiet. Whenever a human wants to step in, they can pause the AI with one click and take over the conversation.

Your team gets AI reply suggestions when they need a fast draft, private Whisper notes that the customer never sees, `/` canned shortcuts, and one-click links to your payment pages, calendars, and case studies. Inside the chat, a live Lead Drawer gives reps everything on the go: the person's Instagram profile, tags, pipeline stage, AI qualification summary, pain points, budget, scheduled follow-ups (which you can send early or cancel), and a button to mark deals as Closed Won and record revenue.

### Visual Automation Builder and AI Sales Agent

Build multi-step DM funnels on a drag-and-drop canvas without writing code. Start from ready-made templates, describe what you want in plain English and let AI build the flow for you, or test the whole conversation in a live phone preview before turning it on.

Drop in a **Profile Scoring** node to automatically score leads, catch deal-breakers, apply CRM tags, move pipeline stages, and route qualified buyers differently from casual browsers. Add an **AI Sales Agent** node with your own custom prompt so the AI can run the full sales conversation on autopilot: answering questions, sharing booking and payment links, creating follow-up sequences, and escalating VIPs or exit intents to your team. Built-in Flow Analytics show how each step performs with funnel percentages, drop-off rates, branch splits, and closed revenue right on your canvas.

### Comment, Live, Story, and Icebreaker Triggers

Turn public engagement on your posts, Reels, Instagram Live broadcasts, and Stories into private DM conversations automatically. When someone comments a keyword, Instance can auto-like their comment and send the right DM right away. Built-in typo matching catches mobile spelling mistakes, spam protection hides toxic or scam comments before sending anything, and message rotation keeps your replies varied. You can also set up tap-to-start FAQ Icebreaker buttons right inside your Instagram DM screen.

When people mention you in their Stories, Instance automatically saves every mention into your CRM's Story Mentions and UGC tab with VIP follower detection and promo code support, so you can download the clip, open Instagram to repost or mention them back, and track what you have already reposted. A built-in notification bell alerts your team for milestones, Story mentions, and newly qualified leads.

### Rich DMs, Follower Gate, and Lead Capture

Send messages that feel native to Instagram, including swipeable product cards, clickable buttons, quick replies, voice notes, images, and PDFs. You can require people to follow your account before unlocking a link or freebie, and collect verified emails and phone numbers directly inside the chat.

### Built-In CRM and Pipeline

Keep every prospect organized in a clean table or a drag-and-drop Kanban pipeline board. Create your own pipeline stages and company tags, filter leads by where they came from, who on your team owns the chat, or whether they are ready to buy, and open the Lead Drawer anytime to inspect full lead details, update stages, or view follow-ups. You can export your lead list to CSV anytime.

### Content Scheduler

Plan, preview, and publish your Instagram Photos, Reels, Carousels, and Stories from one calendar. Switch between month, week, list, and daily views, manage multiple Instagram accounts, and link any scheduled post to a comment or Story automation so your DM funnel goes live the exact moment your post is published.

### Bio Link Page

Build a custom landing page for your Instagram bio with a live mobile preview. Showcase product cards, add an FAQ section, lock exclusive links behind a passcode or email signup, and add one-tap buttons that open an Instagram or WhatsApp chat with a pre-filled keyword. Any lead who fills out your bio link form is saved straight into your CRM and your connected email list.

### Audience Lists and Email Sync

Group captured emails and phone numbers into organized lists and filter by how you want to reach them. Export lists to CSV or Excel, or connect Klaviyo, Mailchimp, Kit, Flodesk, or ActiveCampaign to sync new leads automatically as they come in and bulk-push existing lists with automatic retry if a sync ever fails.

### Performance Analytics

See what is actually driving revenue, not just clicks. Track total leads, qualified prospects, closed deals, revenue, funnel drop-off points, how fast the AI responds, and how each teammate is performing in Sales Chat.

### Team Roles, Workspaces, and AI Connectors

Run multiple brands or client workspaces from one dashboard with role-based permissions for your team (`Owner`, `Admin`, `Maintainer`, and `Viewer`). Owners and Admins can assign or round-robin distribute chats across reps, Maintainers can claim unassigned leads and close deals (with an optional Strict Mode so they only see their own and unassigned chats), and Viewers get safe read-only access.

Connect your favorite AI providers (Groq, OpenAI, Anthropic, Gemini, DeepSeek, xAI, OpenRouter, Mistral, Perplexity) or add any custom model and OpenAI-compatible endpoint. Set up automatic failover so replies never stall if one provider goes down, test prompts in the built-in playground, and track token usage, estimated spend, and response speed. You can also run the dashboard in 8 languages.

There is much more inside the app. Browse the [Features Guide](https://tryinstance.vercel.app/docs/features/sales-chat) in the docs to explore every workflow in detail.

## <img src=".github/assets/icons/terminal.svg" width="19" height="19" align="absmiddle" alt="" /> REST API and MCP Server

Connect Claude Desktop, Cursor, Windsurf, Claude Code, or automation tools like Make, Zapier, and n8n directly to your workspace:

- **Public REST API**: Manage contacts, tags, pipeline stages, Sales Chat threads, automations, audience lists, bio links, scheduled posts, and analytics, or subscribe to outbound webhooks when new leads or deals arrive.
- **Official MCP Server (`instance-mcp`)**: Give your AI assistant direct access to your Instance workspace over HTTPS:

```sh
# Claude Code CLI
claude mcp add instance -- npx -y instance-mcp

# Or run directly via npx (used by Claude Desktop, Cursor, and Windsurf)
npx -y instance-mcp
```
Browse the **[instance mcp](https://www.npmjs.com/package/instance-mcp)**


## <img src=".github/assets/icons/shield-check.svg" width="19" height="19" align="absmiddle" alt="" /> Built-In Instagram Safety

Instance is built around Meta's official messaging rules so your account stays safe as volume grows. Automated replies respect Instagram's 24-hour messaging window while giving human reps up to 7 days to follow up in Sales Chat. Replies are paced naturally with rate limits and randomized delays, the bot pauses automatically for 30 minutes whenever you reply manually from your phone, and spam comments are hidden before any DM goes out.


<br />

## <img src=".github/assets/icons/building.svg" width="19" height="19" align="absmiddle" alt="" /> Contact us

Contact us if you are interested in **Managed Team Deployment** on your own server or a **White-Label Commercial License** for your agency or organization. You can also explore [Pricing & Licensing](https://tryinstance.vercel.app/pricing).

<a href="https://cal.com/sumama-khan/instance"><img alt="Book us with Cal.com" src="https://cal.com/book-with-cal-dark.svg" /></a>

<br />

## <img src=".github/assets/icons/zap.svg" width="19" height="19" align="absmiddle" alt="" /> Quickstart

### Docker (Recommended)

```sh
git clone https://github.com/sumamakhan761/tryinstance.git && cd instance
cp .env.example .env
# Add your NEXTAUTH_SECRET and Meta App credentials in .env
docker compose up -d
```

### Local Development

```sh
git clone https://github.com/sumamakhan761/tryinstance.git && cd instance
pnpm install
cp .env.example .env
pnpm db:generate && pnpm db:push
pnpm dev
```


## <img src=".github/assets/icons/book-open.svg" width="19" height="19" align="absmiddle" alt="" /> Documentation Directory

Complete setup guides, feature walkthroughs, API references, and MCP setup instructions are available in our documentation portal:

| Document | Purpose | Online Docs Link |
| :--- | :--- | :--- |
| **Overview** | Platform overview, SaaS comparison, and core stack components. | [Read Overview](https://tryinstance.vercel.app/docs/overview) |
| **Installation** | Local setup with PostgreSQL, Redis, NextAuth, and Cloudflare R2. | [Read Installation](https://tryinstance.vercel.app/docs/installation) |
| **Docker** | One-command container stack (`web`, `api`, `workers`, `postgres`, `redis`). | [Read Docker Guide](https://tryinstance.vercel.app/docs/docker) |
| **Production Deployment** | Production env vars, Prisma migrations, HTTPS webhooks, and health checks. | [Read Deployment](https://tryinstance.vercel.app/docs/deployment) |
| **Instagram Setup** | Meta Developer App creation, OAuth scopes, webhooks, and Testers. | [Read Instagram Setup](https://tryinstance.vercel.app/docs/instagram-setup) |
| **Meta App Review** | Live Mode, Business Verification, and permission review templates. | [Read App Review Guide](https://tryinstance.vercel.app/docs/meta-app-review) |
| **Safety & Anti-Ban** | Messaging windows, rate limits, jitter, health recovery, and spam shield. | [Read Safety Guide](https://tryinstance.vercel.app/docs/safety) |
| **Features** | Walkthroughs for Sales Chat, Automations, CRM, Bio Links, Posting, and more. | [Read Features](https://tryinstance.vercel.app/docs/features/sales-chat) |
| **API Reference** | Interactive REST API docs (`/api/v1/*`) and outbound webhooks. | [Read API Reference](https://tryinstance.vercel.app/docs/api-reference/introduction) |
| **MCP Server** | `instance-mcp` setup for Claude, Cursor, Windsurf, and MCP tools. | [Read MCP Guide](https://tryinstance.vercel.app/docs/mcp/overview) |


## <img src=".github/assets/icons/layers.svg" width="19" height="19" align="absmiddle" alt="" /> Tech Stack

- **Frontend**: Next.js 16 (App Router), React 19, next-intl, Tailwind CSS, Lucide Icons, React Flow (`@xyflow/react`), Recharts, Chart.js, Framer Motion
- **Backend API**: NestJS 11, Express, Class Validator, Passport / NextAuth, Prisma ORM
- **Database**: PostgreSQL 16
- **Queue and Cache**: Redis 7, BullMQ, IoRedis
- **Media Storage**: Cloudflare R2 (S3-compatible)
- **AI and Integrations**: `@instance/ai-connectors`, `@instance/email-connectors`, `instance-mcp`
- **Monorepo Engine**: Turborepo, pnpm workspaces


## <img src=".github/assets/icons/git-pull-request.svg" width="19" height="19" align="absmiddle" alt="" /> Contributing

Contributions from the open-source community are warmly welcome! Please review [CONTRIBUTING.md](CONTRIBUTING.md) for contribution guidelines, branch conventions, and development workflows.

## <img src=".github/assets/icons/lock.svg" width="19" height="19" align="absmiddle" alt="" /> Security

For vulnerability disclosures and security policies, please consult [SECURITY.md](SECURITY.md).

## <img src=".github/assets/icons/scale.svg" width="19" height="19" align="absmiddle" alt="" /> License

- Instance platform (`apps/*`, `packages/*` except `packages/mcp`): [AGPL-3.0 License](LICENSE)
- `instance-mcp` (`packages/mcp`): [AGPL-3.0 License](packages/mcp/LICENSE)


## Repo Activity

![Repository Activity](https://repobeats.axiom.co/api/embed/24b53ec6f318aa8686a028e2813f6465b5251d23.svg)

<a href="https://www.opensourcealternatives.to"><img src="https://www.opensourcealternatives.to/badge-osa.svg" alt="As seen on Open Source Alternatives"></a>

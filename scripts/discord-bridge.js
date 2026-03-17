#!/usr/bin/env node
// SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * Discord -> NemoClaw bridge.
 *
 * Messages from Discord are forwarded to the OpenClaw agent running
 * inside the sandbox. When the agent needs external access, the
 * OpenShell TUI lights up for approval. Responses go back to Discord.
 *
 * Env:
 *   DISCORD_BOT_TOKEN   — from Discord Developer Portal
 *   NVIDIA_API_KEY      — for inference
 *   SANDBOX_NAME        — sandbox name (default: nemoclaw)
 *   DISCORD_CHANNEL_ID  — channel to listen on (optional, accepts all channels if unset)
 *   ALLOWED_USER_IDS    — comma-separated Discord user IDs to accept (optional, accepts all if unset)
 */

const { Client, GatewayIntentBits, Partials } = require("discord.js");
const { execSync, spawn } = require("child_process");
const fs = require("fs");

const TOKEN = process.env.DISCORD_BOT_TOKEN;
const API_KEY = process.env.NVIDIA_API_KEY;
const SANDBOX = process.env.SANDBOX_NAME || "nemoclaw";
const CHANNEL_ID = process.env.DISCORD_CHANNEL_ID || "";
const ALLOWED_USERS = process.env.ALLOWED_USER_IDS
  ? process.env.ALLOWED_USER_IDS.split(",").map((s) => s.trim())
  : null;

if (!TOKEN) { console.error("DISCORD_BOT_TOKEN required"); process.exit(1); }
if (!API_KEY) { console.error("NVIDIA_API_KEY required"); process.exit(1); }

const activeLocks = new Set();

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.DirectMessages,
  ],
  partials: [Partials.Channel],
});

// ── Run agent inside sandbox ──────────────────────────────────────

function runAgentInSandbox(message, sessionId) {
  return new Promise((resolve) => {
    const sshConfig = execSync(`openshell sandbox ssh-config ${SANDBOX}`, { encoding: "utf-8" });

    // Write temp ssh config
    const confPath = `/tmp/nemoclaw-discord-ssh-${sessionId}.conf`;
    fs.writeFileSync(confPath, sshConfig);

    const escaped = message.replace(/'/g, "'\\''");
    const cmd = `export NVIDIA_API_KEY='${API_KEY}' && nemoclaw-start openclaw agent --agent main --local -m '${escaped}' --session-id 'discord-${sessionId}'`;

    const proc = spawn("ssh", ["-T", "-F", confPath, `openshell-${SANDBOX}`, cmd], {
      timeout: 120000,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";

    proc.stdout.on("data", (d) => (stdout += d.toString()));
    proc.stderr.on("data", (d) => (stderr += d.toString()));

    proc.on("close", (code) => {
      try { fs.unlinkSync(confPath); } catch {}

      // Extract the actual agent response — skip setup lines
      const lines = stdout.split("\n");
      const responseLines = lines.filter(
        (l) =>
          !l.startsWith("Setting up NemoClaw") &&
          !l.startsWith("[plugins]") &&
          !l.startsWith("(node:") &&
          !l.includes("NemoClaw ready") &&
          !l.includes("NemoClaw registered") &&
          !l.includes("openclaw agent") &&
          !l.includes("┌─") &&
          !l.includes("│ ") &&
          !l.includes("└─") &&
          l.trim() !== "",
      );

      const response = responseLines.join("\n").trim();

      if (response) {
        resolve(response);
      } else if (code !== 0) {
        resolve(`Agent exited with code ${code}. ${stderr.trim().slice(0, 500)}`);
      } else {
        resolve("(no response)");
      }
    });

    proc.on("error", (err) => {
      resolve(`Error: ${err.message}`);
    });
  });
}

// ── Discord message handler ──────────────────────────────────────

client.on("messageCreate", async (msg) => {
  if (msg.author.bot) return;

  // User filter (if set)
  if (ALLOWED_USERS && !ALLOWED_USERS.includes(msg.author.id)) return;

  // Channel filter (if set)
  if (CHANNEL_ID && msg.channel.id !== CHANNEL_ID) return;

  // Must mention the bot or be in the designated channel or DM
  const isMention = msg.mentions.has(client.user);
  const isDM = !msg.guild;
  const isDesignatedChannel = CHANNEL_ID && msg.channel.id === CHANNEL_ID;

  if (!isMention && !isDM && !isDesignatedChannel) return;

  // Strip bot mention from message
  let content = msg.content.replace(/<@!?\d+>/g, "").trim();
  if (!content) {
    await msg.reply("Send me a message and I'll run it through the NemoClaw agent.");
    return;
  }

  // Prevent concurrent runs per user
  const userId = msg.author.id;
  if (activeLocks.has(userId)) {
    await msg.reply("Still working on your last message. Hang tight.");
    return;
  }

  activeLocks.add(userId);
  const sessionId = `${userId}-${Date.now()}`;

  const channelName = msg.channel.isDMBased() ? "DM" : msg.channel.name;
  const userName = msg.author.username;
  console.log(`[${channelName}] ${userName}: ${content.slice(0, 80)}`);

  // Show typing
  const typingInterval = setInterval(() => {
    msg.channel.sendTyping().catch(() => {});
  }, 5000);
  msg.channel.sendTyping().catch(() => {});

  try {
    const response = await runAgentInSandbox(content, sessionId);
    clearInterval(typingInterval);

    console.log(`[${channelName}] agent: ${response.slice(0, 80)}...`);

    // Discord max message length is 2000
    const chunks = [];
    for (let i = 0; i < response.length; i += 1950) {
      chunks.push(response.slice(i, i + 1950));
    }

    for (let i = 0; i < chunks.length; i++) {
      if (i === 0) {
        await msg.reply(chunks[i]);
      } else {
        await msg.channel.send(chunks[i]);
      }
    }
  } catch (err) {
    clearInterval(typingInterval);
    console.error(`Error: ${err.message}`);
    await msg.reply(`Error: ${err.message}`).catch(() => {});
  } finally {
    activeLocks.delete(userId);
  }
});

// ── Main ──────────────────────────────────────────────────────────

client.once("ready", () => {
  console.log("");
  console.log("  ┌─────────────────────────────────────────────────────┐");
  console.log("  │  NemoClaw Discord Bridge                            │");
  console.log("  │                                                     │");
  console.log(`  │  Bot:      ${(client.user.tag + "                           ").slice(0, 44)}│`);
  console.log("  │  Sandbox:  " + (SANDBOX + "                              ").slice(0, 40) + "│");
  console.log("  │  Model:    local or cloud inference                 │");
  console.log("  │                                                     │");
  console.log("  │  Messages are forwarded to the OpenClaw agent      │");
  console.log("  │  inside the sandbox. Run 'openshell term' in       │");
  console.log("  │  another terminal to monitor + approve egress.     │");
  console.log("  └─────────────────────────────────────────────────────┘");
  console.log("");

  client.user.setPresence({
    status: "online",
    activities: [{ name: "NemoClaw agent", type: 0 }],
  });
});

client.login(TOKEN);

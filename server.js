require("dotenv").config();
const express = require("express");
const multer = require("multer");
const path = require("path");

const app = express();
const upload = multer({ storage: multer.memoryStorage() });

app.use(express.json({ limit: "2mb" }));
app.use(express.static(__dirname));
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});


let uploadedDocName = "";
let uploadedDocText = "";

async function extractPdfText(buffer) {
  const mod = require("pdf-parse");
  if (typeof mod === "function") {
    const parsed = await mod(buffer);
    return (parsed && parsed.text) ? parsed.text : "";
  }
  if (mod && typeof mod.PDFParse === "function") {
    const parser = new mod.PDFParse({ data: new Uint8Array(buffer) });
    const result = await parser.getText();
    if (typeof parser.destroy === "function") await parser.destroy();
    return (result && result.text) ? result.text : "";
  }
  throw new Error("Unsupported pdf-parse export");
}

app.post("/api/upload", upload.single("file"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: "No file uploaded" });
    uploadedDocName = req.file.originalname || "document";
    const isPdf = req.file.mimetype === "application/pdf" || uploadedDocName.toLowerCase().endsWith(".pdf");
    uploadedDocText = isPdf
      ? (await extractPdfText(req.file.buffer)).trim()
      : req.file.buffer.toString("utf8").trim();
    return res.json({ ok: true, fileName: uploadedDocName, chars: uploadedDocText.length });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Upload failed" });
  }
});

function buildSystemPrompt(mode, language) {
  const modeRule = mode === "debate"
    ? "Be sharp, critical, and give counterarguments grounded in the document."
    : "Be a clear, structured, patient tutor.";
  const langRule = language === "am"
    ? "Respond in Amharic."
    : language === "en"
    ? "Respond in English."
    : "Match the user's language.";
  const docContext = uploadedDocText
    ? `\n\nDocument (${uploadedDocName}):\n${uploadedDocText.slice(0, 60000)}`
    : "";
  return `You are Biruk Tsige AI. ${modeRule} ${langRule}${docContext}`;
}

async function callGemini(systemPrompt, message) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error("GEMINI_API_KEY missing in .env");
  const model = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      system_instruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: "user", parts: [{ text: message }] }],
    }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error?.message || `Gemini HTTP ${res.status}`);
  return data?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("").trim() || "No reply";
}

async function callOllama(systemPrompt, message) {
  const baseUrl = process.env.OLLAMA_URL || "http://127.0.0.1:11434";
  const model = process.env.OLLAMA_MODEL || "llama3";
  const res = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      stream: false,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: message },
      ],
    }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error || `Ollama HTTP ${res.status}`);
  return data?.message?.content?.trim() || "No reply";
}

app.post("/api/chat", async (req, res) => {
  try {
    const { message, mode = "tutor", provider = "gemini", language = "auto" } = req.body || {};
    if (!message || !String(message).trim()) return res.status(400).json({ error: "Empty prompt" });
    const systemPrompt = buildSystemPrompt(mode, language);
    const reply = provider === "ollama"
      ? await callOllama(systemPrompt, String(message).trim())
      : await callGemini(systemPrompt, String(message).trim());
    return res.json({ reply });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Chat error" });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Biruk Tsige AI running at http://localhost:${PORT}`));

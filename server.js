const express = require("express");
const cors = require("cors");
const path = require("path");
const multer = require("multer");
const { execFile } = require("child_process");
const fs = require("fs");
const os = require("os");

const app = express();
const PORT = process.env.PORT || 3000; // Railway uses PORT env variable

// ── Path to Python (Railway vs Local) ───────────────────────────────────────
let PYTHON_PATH;
if (process.env.RAILWAY_ENVIRONMENT) {
  // On Railway, use system python
  PYTHON_PATH = "python3";
} else {
  // Local, use venv
  PYTHON_PATH = path.join(__dirname, "venv/bin/python");
}

const WHISPER_SCRIPT = path.join(__dirname, "whisper_transcribe.py");

console.log("✅ Python path:", PYTHON_PATH);
console.log("✅ Whisper script:", WHISPER_SCRIPT);
console.log("✅ Environment:", process.env.RAILWAY_ENVIRONMENT || "local");

// ── Multer — save audio to temp folder ──────────────────────────────────────
const upload = multer({
  dest: os.tmpdir(),
  limits: { fileSize: 25 * 1024 * 1024 }, // 25MB max
});

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

// ── Health check ─────────────────────────────────────────────────────────────
app.get("/api/health", (req, res) => {
  res.json({
    status: "ok",
    python: PYTHON_PATH,
    environment: process.env.RAILWAY_ENVIRONMENT || "local",
    timestamp: new Date().toISOString(),
  });
});

// ── Main transcription endpoint ───────────────────────────────────────────────
app.post("/api/transcribe", upload.single("audio"), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: "No audio file received" });
  }

  const lang = req.body.lang || "ne";
  const inputPath = req.file.path;
  const renamedPath = inputPath + ".webm";

  try {
    fs.renameSync(inputPath, renamedPath);
  } catch (e) {
    console.error("Failed to rename file:", e);
    return res.status(500).json({ error: "Failed to process audio file" });
  }

  console.log("─".repeat(50));
  console.log(`[${new Date().toISOString()}]`);
  console.log(`Language  : ${lang}`);
  console.log(`Audio file: ${renamedPath}`);
  console.log(`File size : ${req.file.size} bytes`);

  execFile(
    PYTHON_PATH,
    [WHISPER_SCRIPT, renamedPath, lang],
    {
      timeout: 120000, // 2 min timeout
      maxBuffer: 1024 * 1024 * 10, // 10MB buffer
    },
    (error, stdout, stderr) => {
      // Cleanup temp file
      try {
        fs.unlinkSync(renamedPath);
      } catch (e) {
        // Ignore cleanup errors
      }

      if (stderr) {
        console.log("Whisper output:", stderr.slice(0, 300));
      }

      if (error) {
        console.error("❌ Whisper failed:");
        console.error("Error code:", error.code);
        console.error("Stderr:", stderr);

        return res.status(500).json({
          error: "Transcription failed",
          detail: stderr || error.message,
        });
      }

      try {
        const trimmed = stdout.trim();

        if (!trimmed) {
          return res.status(500).json({
            error: "Whisper returned empty output",
          });
        }

        const result = JSON.parse(trimmed);

        console.log(`✅ Transcript: ${result.transcript}`);
        console.log("─".repeat(50));

        return res.json({
          transcript: result.transcript,
          lang,
          timestamp: new Date().toISOString(),
        });
      } catch (parseError) {
        console.error("❌ Failed to parse whisper output:");
        console.error("Raw stdout:", stdout);

        return res.status(500).json({
          error: "Failed to parse transcription output",
          raw: stdout,
        });
      }
    }
  );
});

// ── 404 handler ───────────────────────────────────────────────────────────────
app.use((req, res) => {
  res.status(404).json({ error: "Route not found" });
});

// ── Global error handler ──────────────────────────────────────────────────────
app.use((err, req, res, next) => {
  console.error("Unhandled error:", err);
  res.status(500).json({ error: "Internal server error" });
});

// ── Start server ──────────────────────────────────────────────────────────────
app.listen(PORT, "0.0.0.0", () => {
  console.log("=".repeat(50));
  console.log(`✅ Server running on port ${PORT}`);
  console.log("=".repeat(50));
}).on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.error(`❌ Port ${PORT} is already in use`);
    process.exit(1);
  }
});
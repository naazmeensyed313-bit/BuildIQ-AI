import './src/config/env.js';
import express from 'express';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import multer from 'multer';
import db from './src/db/index.js';
import fs from 'fs';
import { generateGeminiText, getGeminiClient } from './src/services/gemini.js';
import { getDocumentContextForChat, queueDocumentAnalysis } from './src/services/documentAnalysis.js';

const uploadDir = path.join(process.cwd(), 'uploads');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, uploadDir);
  },
  filename: (_req, file, cb) => {
    cb(null, `${Date.now()}-${file.originalname}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 500 * 1024 * 1024 },
});

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  app.use(express.json());

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      message: 'Backend service is running',
      geminiConfigured: Boolean(getGeminiClient()),
    });
  });

  app.post('/api/login', (req, res) => {
    const { email, password } = req.body;
    try {
      const stmt = db.prepare('SELECT id, email, role FROM users WHERE email = ? AND password = ?');
      const user = stmt.get(email, password);

      if (user) {
        res.json({ token: 'mock-jwt-token-7x92b', user });
      } else {
        res.status(401).json({ error: 'Invalid credentials' });
      }
    } catch (error) {
      console.error(error);
      res.status(500).json({ error: 'Database error' });
    }
  });

  app.post('/api/documents/upload', upload.single('file'), (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({ error: 'No file uploaded' });
      }

      const insert = db.prepare(
        'INSERT INTO documents (filename, filepath, type, analysis_status) VALUES (?, ?, ?, ?)'
      );
      const info = insert.run(req.file.originalname, req.file.path, req.file.mimetype, 'pending');

      queueDocumentAnalysis(Number(info.lastInsertRowid));

      res.json({
        success: true,
        documentId: info.lastInsertRowid,
        filename: req.file.originalname,
        analysisStatus: 'pending',
      });
    } catch (error) {
      console.error('Upload Error:', error);
      res.status(500).json({ error: 'Failed to upload document' });
    }
  });

  app.get('/api/documents', (_req, res) => {
    try {
      const docs = db
        .prepare(
          `SELECT id, filename, type, uploaded_at, analysis_status, analysis_summary, doc_type, ai_confidence
           FROM documents
           ORDER BY uploaded_at DESC`
        )
        .all();
      res.json(docs);
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch documents' });
    }
  });

  app.get('/api/documents/:id', (req, res) => {
    try {
      const doc = db
        .prepare(
          `SELECT id, filename, type, uploaded_at, analysis_status, analysis_summary, doc_type, ai_confidence
           FROM documents
           WHERE id = ?`
        )
        .get(req.params.id);

      if (!doc) {
        return res.status(404).json({ error: 'Document not found' });
      }

      res.json(doc);
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch document' });
    }
  });

  app.post('/api/documents/:id/analyze', (req, res) => {
    try {
      const documentId = Number(req.params.id);
      const doc = db.prepare('SELECT id FROM documents WHERE id = ?').get(documentId);
      if (!doc) {
        return res.status(404).json({ error: 'Document not found' });
      }

      queueDocumentAnalysis(documentId);
      res.json({ success: true, message: 'Analysis started', analysisStatus: 'processing' });
    } catch (error) {
      res.status(500).json({ error: 'Failed to start analysis' });
    }
  });

  app.post('/api/reports/generate', async (req, res) => {
    const { title, type } = req.body;

    try {
      const docsCount = db.prepare('SELECT COUNT(*) as count FROM documents').get() as { count: number };
      const reportsCount = db.prepare('SELECT COUNT(*) as count FROM reports').get() as { count: number };
      const actionsCount = db.prepare('SELECT COUNT(*) as count FROM actions').get() as { count: number };
      const failedDocs = db
        .prepare("SELECT COUNT(*) as count FROM documents WHERE analysis_status = 'failed'")
        .get() as { count: number };

      let content = `Report: ${title || 'Generated Report'}\nType: ${type || 'Custom'}\nGenerated at: ${new Date().toISOString()}\n\n`;
      content += `Documents in system: ${docsCount.count}\nReports generated: ${reportsCount.count}\nLogged actions: ${actionsCount.count}\nDocuments with analysis failures: ${failedDocs.count}\n`;

      const gemini = getGeminiClient();
      if (gemini) {
        try {
          const aiContent = await generateGeminiText(
            `Generate a concise executive ${type || 'project'} report titled "${
              title || 'Generated Report'
            }" for a data centre EPC project.
Use these live project metrics:
- Uploaded documents: ${docsCount.count}
- Prior reports generated: ${reportsCount.count}
- Logged platform actions: ${actionsCount.count}
- Document analysis failures: ${failedDocs.count}

Recent document intelligence:
${getDocumentContextForChat(3)}

Format as markdown with summary, key findings, risks, and recommended actions.`
          );
          content = aiContent;
        } catch (error) {
          console.error('AI Generation Error:', error);
          content += `\n\n**AI Generation Note:** Failed to generate AI insights. Please check API key and configuration.`;
        }
      }

      const insert = db.prepare('INSERT INTO reports (title, type, status, content) VALUES (?, ?, ?, ?)');
      const info = insert.run(title || 'Generated Report', type || 'Custom', 'completed', content);

      res.json({
        success: true,
        reportId: info.lastInsertRowid,
        message: 'Report generated successfully',
        content,
      });
    } catch (error) {
      console.error('Report generation error:', error);
      res.status(500).json({ error: 'Failed to generate report' });
    }
  });

  app.get('/api/reports', (_req, res) => {
    try {
      const reports = db
        .prepare('SELECT id, title, type, status, created_at FROM reports ORDER BY created_at DESC')
        .all();
      res.json({ reports });
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch reports' });
    }
  });

  app.get('/api/dashboard/stats', (_req, res) => {
    try {
      const docsCount = db.prepare('SELECT COUNT(*) as count FROM documents').get() as { count: number };
      const reportsCount = db.prepare('SELECT COUNT(*) as count FROM reports').get() as { count: number };
      const actionsCount = db.prepare('SELECT COUNT(*) as count FROM actions').get() as { count: number };
      const failedDocs = db
        .prepare("SELECT COUNT(*) as count FROM documents WHERE analysis_status = 'failed'")
        .get() as { count: number };
      const pendingDocs = db
        .prepare("SELECT COUNT(*) as count FROM documents WHERE analysis_status IN ('pending', 'processing')")
        .get() as { count: number };
      const completedDocs = db
        .prepare("SELECT COUNT(*) as count FROM documents WHERE analysis_status = 'completed'")
        .get() as { count: number };

      const complianceScore =
        docsCount.count === 0
          ? 94
          : Math.max(70, Math.min(100, 100 - failedDocs.count * 8 - pendingDocs.count * 2));

      res.json({
        activeProjects: Math.max(1, Math.min(24, 8 + Math.floor(reportsCount.count / 2))),
        complianceScore,
        openIssues: failedDocs.count + pendingDocs.count + Math.min(3, actionsCount.count % 4),
        uploadedDocuments: docsCount.count,
        reportsGenerated: reportsCount.count,
        documentsAnalyzed: completedDocs.count,
        processingJobs: pendingDocs.count,
      });
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch dashboard stats' });
    }
  });

  app.post('/api/actions', (req, res) => {
    const { action_type, details } = req.body;
    try {
      const insert = db.prepare('INSERT INTO actions (action_type, details) VALUES (?, ?)');
      insert.run(action_type, details || '');
      res.json({ success: true, message: `Action '${action_type}' recorded.` });
    } catch (error) {
      res.status(500).json({ error: 'Failed to record action' });
    }
  });

  app.post('/api/chat', async (req, res) => {
    try {
      const { message, context } = req.body;
      if (!message || !String(message).trim()) {
        return res.status(400).json({ error: 'Message is required' });
      }

      if (!getGeminiClient()) {
        return res.status(503).json({
          error: 'GEMINI_API_KEY is not configured. Add it to your .env file.',
        });
      }

      const docsCount = db.prepare('SELECT COUNT(*) as count FROM documents').get() as { count: number };
      const reportsCount = db.prepare('SELECT COUNT(*) as count FROM reports').get() as { count: number };
      const documentContext = getDocumentContextForChat(5);

      const systemPrompt = `You are BuildIQ Copilot, an AI construction assistant for data centre EPC projects.
You have access to a database with ${docsCount.count} uploaded documents and ${
        reportsCount.count
      } generated reports.

Use the following uploaded document intelligence when answering:
${documentContext}

Additional user-provided context: ${context || 'None'}

Answer clearly in markdown. If the uploaded documents do not contain enough information, say so and provide best-practice EPC guidance.

User query: ${message}`;

      const response = await generateGeminiText(systemPrompt);

      res.json({ response });
    } catch (error) {
      const err = error as Error;
      console.error('Gemini API Error:', err.message);
      const status = /authentication|api key/i.test(err.message) ? 401 : 500;
      res.status(status).json({ error: err.message });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://localhost:${PORT}`);
    console.log(`Gemini configured: ${Boolean(getGeminiClient())}`);
  });
}

startServer().catch((error) => {
  console.error('Failed to start server:', error);
  process.exit(1);
});

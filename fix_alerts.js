import fs from 'fs';
import path from 'path';

const hookImport = `import { useAction } from '../hooks/useAction';\n`;
const hookImportRelative = `import { useAction } from '../../hooks/useAction';\n`;

function processFile(filePath) {
  let content = fs.readFileSync(filePath, 'utf8');
  
  if (!content.includes('alert(')) return;
  if (content.includes('alert(\'Login failed')) return; // Ignore login alerts

  // Calculate import based on depth
  const depth = filePath.split('/').length - 2; // src/pages/File.tsx -> 3 - 2 = 1
  let importStr = `import { useAction } from '` + '../'.repeat(depth) + `hooks/useAction';\n`;

  if (!content.includes('useAction')) {
     const lastImportIndex = content.lastIndexOf('import ');
     const endOfLastImport = content.indexOf('\n', lastImportIndex) + 1;
     content = content.slice(0, endOfLastImport) + importStr + content.slice(endOfLastImport);
  }

  // Inject const { logAction } = useAction(); right after the component declaration
  const funcRegex = /export default function (\w+)\(\) {/;
  const match = content.match(funcRegex);
  if (match) {
      const insertIndex = match.index + match[0].length;
      content = content.slice(0, insertIndex) + `\n  const { logAction } = useAction();` + content.slice(insertIndex);
  }

  content = content.replace(/alert\("([^"]+)"\)/g, 'logAction("$1")');
  content = content.replace(/alert\('([^']+)'\)/g, 'logAction("$1")');

  fs.writeFileSync(filePath, content, 'utf8');
  console.log(`Processed ${filePath}`);
}

const filesToProcess = [
  'src/components/TopBar.tsx',
  'src/components/MobileNav.tsx',
  'src/pages/SupplyChain.tsx',
  'src/pages/Schedule.tsx',
  'src/pages/Documents.tsx',
  'src/pages/Quality.tsx',
  'src/pages/Compliance.tsx',
  'src/pages/Copilot.tsx',
  'src/pages/Reports.tsx'
];

filesToProcess.forEach(processFile);

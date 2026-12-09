import { runTests } from '@vscode/test-electron';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * 扩展宿主内集成测试入口：下载/复用独立 VSCode 实例，
 * 以扩展开发模式加载本扩展，跑 out/test/suite/extension.js。
 * 用法：npm run test:extension
 */
async function main(): Promise<void> {
  const repoRoot = path.resolve(__dirname, '../..');
  try {
    await runTests({
      extensionDevelopmentPath: repoRoot,
      extensionTestsPath: path.join(repoRoot, 'out', 'test', 'suite', 'extension.js'),
      // 打开 fixture workspace：settings.json 把 baseUrl 指向 127.0.0.1:1，
      // LLM 请求确定性立即失败（连接拒绝），悬停应显示错误卡片而非等超时
      launchArgs: [
        '--disable-extensions',
        path.join(repoRoot, 'test', 'fixtures', 'hover-ws'),
        // user-data 挪到短路径：worktree 路径过长时，默认 user-data 下的
        // IPC socket 超过 macOS 103 字符上限导致 VSCode 启动失败（EINVAL）
        '--user-data-dir',
        path.join(os.tmpdir(), `translate-link-vscode-test-${process.pid}`),
      ],
    });
  } catch (err) {
    console.error('扩展宿主测试失败：', err);
    process.exitCode = 1;
  }
}

void main();

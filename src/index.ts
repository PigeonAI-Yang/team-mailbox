import { startServer } from './app.ts';

const server = startServer();
console.log(`团队邮箱管家已启动：http://${server.hostname}:${server.port}`);
console.log('仅监听本机回环地址 127.0.0.1，按 Ctrl+C 停止。');

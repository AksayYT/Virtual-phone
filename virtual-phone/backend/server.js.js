require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const bcrypt = require('bcryptjs');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
    cors: { origin: "*", methods: ["GET", "POST"] }
});

// Статика фронтенда
app.use(express.static(path.join(__dirname, '../frontend')));

// In-memory хранилище (для продакшена замени на MongoDB/PostgreSQL)
const users = new Map();       // username -> { passwordHash, phoneNumber, socketId }
const onlineUsers = new Map(); // socketId -> username

function generateRussianNumber() {
    const codes = ['900','901','902','903','905','906','909','910','915','916','925','926','999'];
    const code = codes[Math.floor(Math.random() * codes.length)];
    const num = String(Math.floor(Math.random() * 10000000)).padStart(7, '0');
    return `+7${code}${num}`;
}

function broadcastOnlineUsers() {
    const list = [];
    for (const [sid, uname] of onlineUsers) {
        const u = users.get(uname);
        list.push({ username: uname, phoneNumber: u?.phoneNumber || null });
    }
    io.emit('online-users', list);
}

function findSocketByUsername(username) {
    for (const [sid, uname] of onlineUsers) {
        if (uname === username) return sid;
    }
    return null;
}

function findUserByNumber(number) {
    for (const [uname, data] of users) {
        if (data.phoneNumber === number) return uname;
    }
    return null;
}

io.on('connection', (socket) => {
    console.log('Connected:', socket.id);

    // AUTH
    socket.on('auth', async ({ username, password }) => {
        if (!username || !password) return socket.emit('auth-error', 'Пустые поля');
        if (username.length > 20) return socket.emit('auth-error', 'Имя слишком длинное');

        let user = users.get(username);
        if (!user) {
            // Регистрация
            const hash = await bcrypt.hash(password, 10);
            user = { passwordHash: hash, phoneNumber: null, socketId: null };
            users.set(username, user);
        } else {
            // Проверка пароля
            const valid = await bcrypt.compare(password, user.passwordHash);
            if (!valid) return socket.emit('auth-error', 'Неверный пароль');
        }

        // Если уже онлайн — отключаем старую сессию
        if (user.socketId && user.socketId !== socket.id) {
            io.to(user.socketId).emit('auth-error', 'Вход с другого устройства');
            io.sockets.sockets.get(user.socketId)?.disconnect();
        }

        user.socketId = socket.id;
        onlineUsers.set(socket.id, username);
        socket.username = username;

        socket.emit('auth-success', { username, phoneNumber: user.phoneNumber });
        broadcastOnlineUsers();
    });

    // GENERATE NUMBER
    socket.on('generate-number', () => {
        const username = socket.username;
        if (!username) return;
        const user = users.get(username);
        if (!user) return;

        let number;
        do { number = generateRussianNumber(); } while (findUserByNumber(number));

        user.phoneNumber = number;
        socket.emit('number-generated', number);
        broadcastOnlineUsers();
    });

    // CALL SIGNALING
    socket.on('call-user', ({ target, offer }) => {
        const from = socket.username;
        if (!from) return;

        // Ищем по имени или номеру
        let targetUsername = target;
        if (target.startsWith('+')) {
            targetUsername = findUserByNumber(target);
        }

        const targetSocket = findSocketByUsername(targetUsername);
        if (!targetSocket) return socket.emit('call-error', 'Пользователь не в сети');

        io.to(targetSocket).emit('incoming-call', { from, offer });
    });

    socket.on('answer-call', ({ target, answer }) => {
        const targetSocket = findSocketByUsername(target);
        if (targetSocket) io.to(targetSocket).emit('call-answered', { answer });
    });

    socket.on('reject-call', ({ target }) => {
        const targetSocket = findSocketByUsername(target);
        if (targetSocket) io.to(targetSocket).emit('call-rejected');
    });

    socket.on('ice-candidate', ({ target, candidate }) => {
        let targetUsername = target;
        if (target.startsWith('+')) targetUsername = findUserByNumber(target);
        const targetSocket = findSocketByUsername(targetUsername);
        if (targetSocket) io.to(targetSocket).emit('ice-candidate', { candidate });
    });

    socket.on('end-call', ({ target }) => {
        let targetUsername = target;
        if (target.startsWith('+')) targetUsername = findUserByNumber(target);
        const targetSocket = findSocketByUsername(targetUsername);
        if (targetSocket) io.to(targetSocket).emit('call-ended');
    });

    // DISCONNECT
    socket.on('disconnect', () => {
        const username = socket.username;
        if (username) {
            onlineUsers.delete(socket.id);
            const user = users.get(username);
            if (user && user.socketId === socket.id) user.socketId = null;
            broadcastOnlineUsers();
        }
        console.log('Disconnected:', socket.id);
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`🚀 VPhone server running on port ${PORT}`));
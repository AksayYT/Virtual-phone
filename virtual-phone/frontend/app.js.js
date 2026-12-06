// Подключение к бэкенду (замени на свой URL после деплоя)
const SERVER_URL = window.location.origin; // или 'https://your-backend.onrender.com'
const socket = io(SERVER_URL);

let localStream = null;
let peerConnection = null;
let currentCallTarget = null;
let callTimer = null;
let callSeconds = 0;
let isMuted = false;
let myUser = null;
let incomingOffer = null;
let incomingFrom = null;

const ICE_SERVERS = {
    iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' }
        // Для продакшена добавь TURN-сервер
    ]
};

// === AUTH ===
function login() {
    const username = document.getElementById('username').value.trim();
    const password = document.getElementById('password').value;
    if (!username || !password) return alert('Заполни все поля');
    socket.emit('auth', { username, password });
}

socket.on('auth-success', (data) => {
    myUser = data;
    document.getElementById('auth-screen').classList.remove('active');
    document.getElementById('main-screen').classList.add('active');
    document.getElementById('display-name').textContent = data.username;
    document.getElementById('my-number').textContent = data.phoneNumber || '—';
    if (data.phoneNumber) {
        document.getElementById('gen-btn').textContent = 'Перегенерировать номер';
    }
});

socket.on('auth-error', (msg) => alert(msg));

function logout() {
    socket.disconnect();
    location.reload();
}

// === NUMBER GENERATION ===
function generateNumber() {
    socket.emit('generate-number');
}

socket.on('number-generated', (number) => {
    document.getElementById('my-number').textContent = number;
    document.getElementById('gen-btn').textContent = 'Перегенерировать номер';
    myUser.phoneNumber = number;
});

// === ONLINE USERS ===
socket.on('online-users', (users) => {
    const list = document.getElementById('online-users');
    list.innerHTML = '';
    users.filter(u => u.username !== myUser?.username).forEach(u => {
        const li = document.createElement('li');
        li.innerHTML = `
            <span>${u.username} ${u.phoneNumber ? '(' + u.phoneNumber + ')' : ''}</span>
            <button onclick="callUser('${u.username}')">📞</button>
        `;
        list.appendChild(li);
    });
});

// === CALLING ===
function callUser(username) {
    document.getElementById('call-target').value = username;
    startCall();
}

async function startCall() {
    const target = document.getElementById('call-target').value.trim();
    if (!target) return alert('Введи номер или имя');
    if (currentCallTarget) return alert('Уже идёт звонок');

    try {
        localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        currentCallTarget = target;

        peerConnection = createPeerConnection(target);
        localStream.getTracks().forEach(track => peerConnection.addTrack(track, localStream));

        const offer = await peerConnection.createOffer();
        await peerConnection.setLocalDescription(offer);

        socket.emit('call-user', { target, offer });
        showCallPanel('Звоним...', target);
    } catch (err) {
        alert('Ошибка доступа к микрофону: ' + err.message);
        cleanupCall();
    }
}

function createPeerConnection(target) {
    const pc = new RTCPeerConnection(ICE_SERVERS);

    pc.onicecandidate = (event) => {
        if (event.candidate) {
            socket.emit('ice-candidate', { target, candidate: event.candidate });
        }
    };

    pc.ontrack = (event) => {
        document.getElementById('remote-audio').srcObject = event.streams[0];
        document.getElementById('call-status').textContent = 'Разговор';
        document.getElementById('call-status').classList.remove('calling');
        startTimer();
    };

    pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed') {
            endCall();
        }
    };

    return pc;
}

// === INCOMING CALL ===
socket.on('incoming-call', ({ from, offer }) => {
    incomingFrom = from;
    incomingOffer = offer;
    document.getElementById('caller-name').textContent = from;
    document.getElementById('incoming-call').classList.remove('hidden');
});

async function acceptCall() {
    document.getElementById('incoming-call').classList.add('hidden');
    if (!incomingOffer || !incomingFrom) return;

    try {
        localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        currentCallTarget = incomingFrom;

        peerConnection = createPeerConnection(incomingFrom);
        localStream.getTracks().forEach(track => peerConnection.addTrack(track, localStream));

        await peerConnection.setRemoteDescription(new RTCSessionDescription(incomingOffer));
        const answer = await peerConnection.createAnswer();
        await peerConnection.setLocalDescription(answer);

        socket.emit('answer-call', { target: incomingFrom, answer });
        showCallPanel('Подключение...', incomingFrom);
    } catch (err) {
        alert('Ошибка: ' + err.message);
        rejectCall();
    }
}

function rejectCall() {
    document.getElementById('incoming-call').classList.add('hidden');
    socket.emit('reject-call', { target: incomingFrom });
    incomingOffer = null;
    incomingFrom = null;
}

socket.on('call-answered', async ({ answer }) => {
    if (peerConnection) {
        await peerConnection.setRemoteDescription(new RTCSessionDescription(answer));
    }
});

socket.on('call-rejected', () => {
    alert('Звонок отклонён');
    cleanupCall();
});

socket.on('call-error', (msg) => {
    alert(msg);
    cleanupCall();
});

socket.on('ice-candidate', async ({ candidate }) => {
    if (peerConnection && candidate) {
        try {
            await peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
        } catch (e) { console.error(e); }
    }
});

socket.on('call-ended', () => {
    cleanupCall();
});

// === CALL CONTROLS ===
function toggleMute() {
    if (!localStream) return;
    isMuted = !isMuted;
    localStream.getAudioTracks().forEach(t => t.enabled = !isMuted);
    document.getElementById('mute-btn').textContent = isMuted ? '🔇 Включить' : '🎤 Микрофон';
}

function endCall() {
    if (currentCallTarget) {
        socket.emit('end-call', { target: currentCallTarget });
    }
    cleanupCall();
}

function cleanupCall() {
    if (peerConnection) { peerConnection.close(); peerConnection = null; }
    if (localStream) { localStream.getTracks().forEach(t => t.stop()); localStream = null; }
    document.getElementById('call-panel').classList.add('hidden');
    document.getElementById('remote-audio').srcObject = null;
    clearInterval(callTimer);
    callTimer = null;
    callSeconds = 0;
    currentCallTarget = null;
    isMuted = false;
    document.getElementById('mute-btn').textContent = '🎤 Микрофон';
}

function showCallPanel(status, peer) {
    document.getElementById('call-panel').classList.remove('hidden');
    document.getElementById('call-status').textContent = status;
    document.getElementById('call-status').classList.add('calling');
    document.getElementById('call-peer').textContent = peer;
    document.getElementById('call-timer').textContent = '00:00';
}

function startTimer() {
    callSeconds = 0;
    clearInterval(callTimer);
    callTimer = setInterval(() => {
        callSeconds++;
        const m = String(Math.floor(callSeconds / 60)).padStart(2, '0');
        const s = String(callSeconds % 60).padStart(2, '0');
        document.getElementById('call-timer').textContent = `${m}:${s}`;
    }, 1000);
}
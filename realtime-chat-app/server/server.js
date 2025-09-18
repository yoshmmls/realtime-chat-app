
// server.js - Node.js + Express + Socket.IO + lowdb (lightweight JSON DB)
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const { Low } = require('lowdb');
const { JSONFile } = require('lowdb/node');
const { nanoid } = require('nanoid');
const path = require('path');
const bodyParser = require('body-parser');

const app = express();
app.use(cors());
app.use(bodyParser.json({ limit: '10mb' })); // allow large payloads for images

// serve client static files
app.use('/', express.static(path.join(__dirname, '../client')));

// lowdb setup
const dbFile = path.join(__dirname, 'db.json');
const adapter = new JSONFile(dbFile);
const db = new Low(adapter);

async function initDB() {
  await db.read();
  db.data = db.data || { users: [], friendRequests: [], messages: [] };
  await db.write();
}
initDB();

async function saveDB(){ await db.write(); }
async function findUserByUsername(username){
  await db.read();
  return db.data.users.find(u=>u.username===username);
}
async function findUserById(id){
  await db.read();
  return db.data.users.find(u=>u.id===id);
}

app.post('/api/register', async (req,res) => {
  const { username, password } = req.body;
  if(!username || !password) return res.status(400).json({ error: 'Missing fields' });
  await db.read();
  if(db.data.users.find(u=>u.username===username)) return res.status(409).json({ error:'User exists' });
  const id = 'USR' + nanoid(6).toUpperCase();
  const user = { id, username, password, profilePic: '', friends: [], gallery: [], history: [] };
  db.data.users.push(user);
  await saveDB();
  res.json({ user: { id: user.id, username: user.username }});
});

app.post('/api/login', async (req,res) => {
  const { username, password } = req.body;
  await db.read();
  const user = db.data.users.find(u=>u.username===username && u.password===password);
  if(!user) return res.status(401).json({ error:'Invalid credentials' });
  user.history = user.history || [];
  user.history.push(new Date().toLocaleString());
  await saveDB();
  res.json({ user: { id: user.id, username: user.username, profilePic: user.profilePic }});
});

app.get('/api/users', async (req,res) => {
  await db.read();
  const users = db.data.users.map(u=>({ id:u.id, username:u.username, profilePic:u.profilePic, friends: u.friends||[] }));
  res.json({ users });
});

app.post('/api/friend-request', async (req,res)=> {
  const { fromId, toId } = req.body;
  if(!fromId || !toId) return res.status(400).json({ error:'missing' });
  await db.read();
  const exists = db.data.friendRequests.find(fr => fr.from===fromId && fr.to===toId);
  if(exists) return res.status(400).json({ error:'already requested' });
  const a = db.data.users.find(u=>u.id===fromId);
  if(a && (a.friends||[]).includes(toId)) return res.status(400).json({ error:'already friends' });
  db.data.friendRequests.push({ id: nanoid(), from: fromId, to: toId, createdAt: new Date().toISOString() });
  await saveDB();
  res.json({ ok:true });
});

app.get('/api/friend-requests/:userId', async (req,res)=> {
  const userId = req.params.userId;
  await db.read();
  const incoming = db.data.friendRequests.filter(fr => fr.to === userId);
  res.json({ incoming });
});

app.post('/api/friend-accept', async (req,res)=> {
  const { fromId, toId } = req.body;
  await db.read();
  db.data.friendRequests = db.data.friendRequests.filter(fr => !(fr.from===fromId && fr.to===toId));
  const a = db.data.users.find(u=>u.id===fromId);
  const b = db.data.users.find(u=>u.id===toId);
  if(a && b){
    a.friends = Array.from(new Set([...(a.friends||[]), toId]));
    b.friends = Array.from(new Set([...(b.friends||[]), fromId]));
  }
  await saveDB();
  res.json({ ok:true });
});

app.get('/api/messages/:a/:b', async (req,res)=> {
  const { a, b } = req.params;
  await db.read();
  const msgs = (db.data.messages || []).filter(m => (m.from===a && m.to===b) || (m.from===b && m.to===a));
  res.json({ messages: msgs });
});

app.get('/api/userdata/:userId', async (req,res)=> {
  const userId = req.params.userId;
  await db.read();
  const user = db.data.users.find(u=>u.id===userId);
  if(!user) return res.json({ data: { gallery: [], history: [], profilePic: '' }});
  res.json({ data: { gallery: user.gallery || [], history: user.history || [], profilePic: user.profilePic || '' }});
});

app.post('/api/saveImage', async (req,res)=> {
  const { userId, data } = req.body;
  if(!userId || !data) return res.status(400).json({ error:'missing' });
  await db.read();
  const user = db.data.users.find(u=>u.id===userId);
  if(!user) return res.status(400).json({ error:'no user' });
  user.gallery = user.gallery || [];
  user.gallery.push(data);
  await saveDB();
  res.json({ ok:true });
});

app.post('/api/deleteImage', async (req,res)=> {
  const { userId, idx } = req.body;
  await db.read();
  const user = db.data.users.find(u=>u.id===userId);
  if(!user) return res.status(400).json({ error:'no user' });
  user.gallery = user.gallery || [];
  user.gallery.splice(idx,1);
  await saveDB();
  res.json({ ok:true });
});

app.post('/api/setProfile', async (req,res)=> {
  const { userId, data } = req.body;
  await db.read();
  const user = db.data.users.find(u=>u.id===userId);
  if(!user) return res.status(400).json({ error:'no user' });
  user.profilePic = data;
  await saveDB();
  res.json({ ok:true });
});

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' }});

const online = {};
const socketsByUser = {};

io.on('connection', (socket)=>{
  console.log('socket connected', socket.id);

  socket.on('init', (userId)=>{
    online[socket.id] = userId;
    socketsByUser[userId] = socket.id;
    io.emit('presence', { userId, online: true });
  });

  socket.on('send_friend_request', async ({ fromId, toId })=>{
    await db.read();
    const exists = db.data.friendRequests.find(fr=>fr.from===fromId && fr.to===toId);
    if(!exists){
      db.data.friendRequests.push({ id: nanoid(), from: fromId, to: toId, createdAt: new Date().toISOString() });
      await saveDB();
      const toSocket = socketsByUser[toId];
      if(toSocket) io.to(toSocket).emit('friend_request_received', { fromId });
    }
  });

  socket.on('private_message', async ({ from, to, text })=>{
    const msg = { id: nanoid(), from, to, text, timestamp: new Date().toISOString() };
    await db.read();
    db.data.messages.push(msg);
    await saveDB();
    const toSocket = socketsByUser[to];
    if(toSocket) io.to(toSocket).emit('private_message', msg);
    socket.emit('private_message', msg);
  });

  socket.on('disconnect', ()=>{
    const uid = online[socket.id];
    if(uid){
      delete socketsByUser[uid];
      io.emit('presence', { userId: uid, online: false });
    }
    delete online[socket.id];
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, ()=> console.log('Server listening on', PORT));

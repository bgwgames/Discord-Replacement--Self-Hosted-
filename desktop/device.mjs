import {
  Aci, ProtocolAddress, IdentityKeyPair, IdentityChange, PrivateKey, PublicKey,
  KEMKeyPair, KEMPublicKey, KyberPreKeyRecord, SignedPreKeyRecord, PreKeyBundle,
  Fingerprint, SessionRecord, SignalMessage, PreKeySignalMessage, CiphertextMessageType,
  SessionStore, IdentityKeyStore, PreKeyStore, SignedPreKeyStore, KyberPreKeyStore,
  processPreKeyBundle, signalEncrypt, signalDecrypt, signalDecryptPreKey,
} from '@signalapp/libsignal-client';
import { createCipheriv, createDecipheriv, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const encode = bytes => Buffer.from(bytes).toString('base64');
const decode = value => Buffer.from(value, 'base64');
const address = id => ProtocolAddress.new(Aci.fromUuid(id), 1);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const symbols = ['🔥', '🙌', '👀', '❤️', '👍', '🎉', '😂', '✨'];

export class Device {
  constructor(path, key, user) {
    this.user = user;
    this.key = key;
    this.db = new DatabaseSync(path);
    this.db.exec('CREATE TABLE IF NOT EXISTS records (id TEXT PRIMARY KEY, value BLOB NOT NULL) STRICT');
    this.select = this.db.prepare('SELECT value FROM records WHERE id = ?');
    this.upsert = this.db.prepare('INSERT INTO records VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET value = excluded.value');
    this.remove = this.db.prepare('DELETE FROM records WHERE id = ?');
    this.scan = this.db.prepare('SELECT id, value FROM records WHERE id GLOB ?');
    let identity = this.read('identity');
    if (!identity) {
      const pair = IdentityKeyPair.generate();
      const signed = PrivateKey.generate();
      const kyber = KEMKeyPair.generate();
      identity = {
        pair: encode(pair.serialize()), registration: randomInt(1, 16384),
        signed: encode(SignedPreKeyRecord.new(randomInt(1, 0x7fffffff), Date.now(), signed.getPublicKey(), signed,
          pair.privateKey.sign(signed.getPublicKey().serialize())).serialize()),
        kyber: encode(KyberPreKeyRecord.new(randomInt(1, 0x7fffffff), Date.now(), kyber,
          pair.privateKey.sign(kyber.getPublicKey().serialize())).serialize()),
      };
      this.write('identity', identity);
    }
    this.pair = IdentityKeyPair.deserialize(decode(identity.pair));
    this.registration = identity.registration;
    this.signed = SignedPreKeyRecord.deserialize(decode(identity.signed));
    this.kyber = KyberPreKeyRecord.deserialize(decode(identity.kyber));
    const device = this;
    this.sessions = new class extends SessionStore {
      async saveSession(name, record) { device.write('session:' + name.name(), encode(record.serialize())); }
      async getSession(name) {
        const value = device.read('session:' + name.name());
        return value ? SessionRecord.deserialize(decode(value)) : null;
      }
      async getExistingSessions(names) {
        return Promise.all(names.map(async name => {
          const record = await this.getSession(name);
          if (!record) throw new Error('Signal session not found.');
          return record;
        }));
      }
    }();
    this.identities = new class extends IdentityKeyStore {
      async getIdentityKey() { return device.pair.privateKey; }
      async getLocalRegistrationId() { return device.registration; }
      async saveIdentity(name, key) {
        const id = 'peer:' + name.name();
        const encoded = encode(key.serialize());
        const prior = device.read(id);
        if (prior && prior !== encoded) throw new Error('A Signal identity changed. Verify the contact before continuing.');
        if (!prior) device.write(id, encoded);
        return IdentityChange.NewOrUnchanged;
      }
      async isTrustedIdentity(name, key) {
        const prior = device.read('peer:' + name.name());
        return !prior || prior === encode(key.serialize());
      }
      async getIdentity(name) {
        const prior = device.read('peer:' + name.name());
        return prior ? PublicKey.deserialize(decode(prior)) : null;
      }
    }();
    this.prekeys = new class extends PreKeyStore {
      async savePreKey() { throw new Error('Unexpected Signal prekey.'); }
      async getPreKey() { throw new Error('Signal prekey not found.'); }
      async removePreKey() { throw new Error('Unexpected Signal prekey.'); }
    }();
    this.signedPrekeys = new class extends SignedPreKeyStore {
      async saveSignedPreKey() { throw new Error('Unexpected signed prekey replacement.'); }
      async getSignedPreKey(id) {
        if (id !== device.signed.id()) throw new Error('Signal signed prekey not found.');
        return device.signed;
      }
    }();
    this.kyberPrekeys = new class extends KyberPreKeyStore {
      async saveKyberPreKey() { throw new Error('Unexpected Kyber prekey replacement.'); }
      async getKyberPreKey(id) {
        if (id !== device.kyber.id()) throw new Error('Signal Kyber prekey not found.');
        return device.kyber;
      }
      async markKyberPreKeyUsed(id, signedId, key) {
        const record = 'used:' + id + ':' + signedId + ':' + encode(key.serialize());
        if (device.read(record)) throw new Error('Signal prekey base key was already used.');
        device.write(record, true);
      }
    }();
  }

  open(id, encrypted) {
    const bytes = Buffer.from(encrypted);
    const cipher = createDecipheriv('aes-256-gcm', this.key, bytes.subarray(0, 12));
    cipher.setAAD(Buffer.from(id));
    cipher.setAuthTag(bytes.subarray(12, 28));
    return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8'));
  }

  read(id) {
    const record = this.select.get(id);
    return record ? this.open(id, record.value) : null;
  }

  write(id, value) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(id));
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
    this.upsert.run(id, Buffer.concat([iv, cipher.getAuthTag(), encrypted]));
  }

  records(prefix) {
    return this.scan.all(prefix + '*').map(({ id, value }) => this.open(id, value));
  }

  async transaction(operation) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = await operation();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  bundle() {
    return {
      identity: encode(this.pair.publicKey.serialize()), registration: this.registration,
      signedId: this.signed.id(), signed: encode(this.signed.publicKey().serialize()), signedSignature: encode(this.signed.signature()),
      kyberId: this.kyber.id(), kyber: encode(this.kyber.publicKey().serialize()), kyberSignature: encode(this.kyber.signature()),
    };
  }

  async security(id) {
    const identity = await this.identities.getIdentity(address(id));
    if (!identity) return null;
    const number = Fingerprint.new(5200, 2, Buffer.from(this.user), this.pair.publicKey, Buffer.from(id), identity)
      .displayableFingerprint().toString();
    return { number, verified: this.read('verified:' + id) === number };
  }

  async verify(id, entered) {
    const info = await this.security(id);
    if (!info || typeof entered !== 'string' || info.number !== entered.replace(/\s/g, '')) {
      throw new Error('The safety number does not match.');
    }
    this.write('verified:' + id, info.number);
  }

  async encrypt(to, bundle, payload) {
    const remote = address(to);
    const local = address(this.user);
    const key = PublicKey.deserialize(decode(bundle.identity));
    if (!(await this.identities.isTrustedIdentity(remote, key))) throw new Error('A Signal identity changed. Delivery was blocked.');
    const existing = await this.sessions.getSession(remote);
    if (!existing?.hasCurrentState()) {
      const keys = PreKeyBundle.new(bundle.registration, 1, null, null, bundle.signedId,
        PublicKey.deserialize(decode(bundle.signed)), decode(bundle.signedSignature), key, bundle.kyberId,
        KEMPublicKey.deserialize(decode(bundle.kyber)), decode(bundle.kyberSignature));
      await processPreKeyBundle(keys, remote, local, this.sessions, this.identities);
    }
    const envelope = randomUUID();
    const cipher = await signalEncrypt(Buffer.from(JSON.stringify({ ...payload, envelope, to })), remote, local, this.sessions, this.identities);
    return { to, envelope, type: cipher.type(), ciphertext: encode(cipher.serialize()) };
  }

  async receive(frame) {
    return this.transaction(async () => {
      if (![frame.from, frame.junction, frame.envelope].every(value => uuid.test(value || '')) || !validRoom(frame.room)) {
        throw new Error('Invalid encrypted routing data.');
      }
      const local = address(this.user);
      const remote = address(frame.from);
      const cipher = decode(frame.ciphertext);
      let bytes;
      if (frame.type === CiphertextMessageType.PreKey) {
        bytes = await signalDecryptPreKey(PreKeySignalMessage.deserialize(cipher), remote, local,
          this.sessions, this.identities, this.prekeys, this.signedPrekeys, this.kyberPrekeys);
      } else if (frame.type === CiphertextMessageType.Whisper) {
        bytes = await signalDecrypt(SignalMessage.deserialize(cipher), remote, local, this.sessions, this.identities);
      } else throw new Error('Unknown Signal ciphertext type.');
      const payload = JSON.parse(Buffer.from(bytes).toString('utf8'));
      if (payload.from !== frame.from || payload.to !== this.user || payload.room !== frame.room ||
          payload.junction !== frame.junction || payload.envelope !== frame.envelope) {
        throw new Error('Encrypted routing data did not match.');
      }
      if (payload.action === 'voice') return { action: 'voice', signal: payload.signal };
      return this.apply(payload);
    });
  }

  async prepare(junction, room, action, input, peers) {
    return this.transaction(async () => {
      const payload = {
        junction, room, action, from: this.user, id: action === 'create' ? randomUUID() : input.id,
        time: Date.now(), text: input.text, reply: input.reply, attachment: input.attachment, emoji: input.emoji,
      };
      const change = this.apply(payload);
      if (!change) throw new Error('That message could not be updated.');
      const envelopes = [];
      let blocked = 0;
      for (const { id, bundle } of peers) {
        const known = await this.identities.getIdentity(address(id));
        if (known && encode(known.serialize()) !== bundle.identity) { blocked++; continue; }
        envelopes.push(await this.encrypt(id, bundle, payload));
      }
      return { change, envelopes, blocked };
    });
  }

  async prepareVoice(junction, room, peer, signal) {
    return this.transaction(() => this.encrypt(peer.id, peer.bundle, {
      action: 'voice', from: this.user, junction, room, signal,
    }));
  }

  history(junction, room) {
    return this.records('message:' + junction + ':' + room + ':')
      .sort((left, right) => left.time - right.time || left.id.localeCompare(right.id));
  }

  directRooms(junction) {
    return this.records('dm:' + junction + ':');
  }

  pin(junction, room, id) {
    const index = messageIndex(junction, room, id);
    const message = this.read(index);
    if (!message) throw new Error('Message is unavailable on this device.');
    message.pinned = !message.pinned;
    this.write(index, message);
    return message;
  }

  rememberDm(junction, room) {
    if (!uuid.test(junction) || !room.startsWith('dm.') || !validRoom(room) || !room.split('.').includes(this.user)) {
      throw new Error('Invalid direct message.');
    }
    this.write('dm:' + junction + ':' + room, { id: room, kind: 'dm', members: room.split('.').slice(1) });
  }

  apply(payload) {
    const { junction, room, id, from, action } = payload;
    const index = messageIndex(junction, room, id);
    if (!uuid.test(from) || (room.startsWith('dm.') && ![from, this.user].every(value => room.split('.').includes(value)))) {
      throw new Error('Invalid message author.');
    }
    const existing = this.read(index);
    if (action === 'create') {
      if (existing || this.read('deleted:' + index)) return null;
      const text = typeof payload.text === 'string' ? payload.text.slice(0, 4000) : '';
      const file = payload.attachment;
      if (!text && !file) throw new Error('Empty message.');
      let attachment;
      if (file) {
        if (typeof file.name !== 'string' || typeof file.data !== 'string' ||
            file.data.length > Math.ceil(8 * 1024 * 1024 / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(file.data)) {
          throw new Error('Invalid encrypted attachment.');
        }
        const size = decode(file.data).byteLength;
        if (!size || size > 8 * 1024 * 1024) throw new Error('Invalid encrypted attachment size.');
        this.write('file:' + index, file.data);
        attachment = { name: file.name.slice(0, 180) || 'attachment', size };
      }
      const message = { junction, room, id, author: from, time: Number.isSafeInteger(payload.time) && payload.time >= 0 &&
        payload.time <= Date.now() + 300_000 ? payload.time : Date.now(), text, reply: uuid.test(payload.reply || '') ? payload.reply : undefined, attachment };
      this.write(index, message);
      if (room.startsWith('dm.')) this.rememberDm(junction, room);
      return { action, message };
    }
    if (!existing) return null;
    if (action === 'delete' && existing.author === from) {
      this.remove.run(index);
      this.remove.run('file:' + index);
      this.write('deleted:' + index, true);
      return { action, message: existing };
    }
    if (action === 'edit' && existing.author === from && typeof payload.text === 'string' && (payload.text || existing.attachment)) {
      existing.text = payload.text.slice(0, 4000);
      existing.edited = true;
    } else if (action === 'reaction' && symbols.includes(payload.emoji)) {
      existing.reactions ||= {};
      const ids = existing.reactions[payload.emoji] || [];
      existing.reactions[payload.emoji] = ids.includes(from) ? ids.filter(id => id !== from) : [...ids, from];
      if (!existing.reactions[payload.emoji].length) delete existing.reactions[payload.emoji];
    } else return null;
    this.write(index, existing);
    return { action, message: existing };
  }

  attachment(junction, room, id) {
    return this.read('file:' + messageIndex(junction, room, id));
  }
}

function validRoom(room) {
  return typeof room === 'string' && (uuid.test(room) || /^dm\.[a-f0-9-]{36}\.[a-f0-9-]{36}$/.test(room) &&
    room.split('.').slice(1).every(value => uuid.test(value)));
}
function messageIndex(junction, room, id) {
  if (!uuid.test(junction) || !validRoom(room) || !uuid.test(id)) throw new Error('Invalid message coordinates.');
  return 'message:' + junction + ':' + room + ':' + id;
}

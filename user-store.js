'use strict';

const mongoose = require('mongoose');

// Users are stored in the "users" collection and reuse the mongoose connection
// already opened by config-store.js (mongoose keeps a single global connection).
const userSchema = new mongoose.Schema(
  {
    googleId: { type: String, required: true, unique: true, index: true },
    email: { type: String, default: '' },
    name: { type: String, default: '' },
    picture: { type: String, default: '' },
    lastLoginAt: { type: Date, default: Date.now },
  },
  {
    collection: 'users',
    timestamps: true,
    minimize: false,
  }
);

const User = mongoose.models.User || mongoose.model('User', userSchema);

/**
 * Upsert a user from a verified Google profile payload.
 * googleProfile: { sub, email, name, picture }
 */
async function findOrCreateGoogleUser(googleProfile) {
  const doc = await User.findOneAndUpdate(
    { googleId: googleProfile.sub },
    {
      $set: {
        email: googleProfile.email || '',
        name: googleProfile.name || '',
        picture: googleProfile.picture || '',
        lastLoginAt: new Date(),
      },
      $setOnInsert: { googleId: googleProfile.sub },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  ).lean();
  return doc;
}

async function findById(id) {
  return User.findById(id).lean();
}

function strip(doc) {
  if (!doc) return null;
  const { _id, __v, createdAt, updatedAt, ...rest } = doc;
  return { userId: String(_id), ...rest };
}

module.exports = { User, findOrCreateGoogleUser, findById, strip };

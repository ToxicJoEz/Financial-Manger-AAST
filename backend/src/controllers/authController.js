import { auditActor } from '../utils/auditContext.js';
import { readNames } from '../utils/people.js';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import prisma, { atomic } from '../db/prisma.js';
import generateToken from '../utils/generateToken.js';
import { logAction } from '../utils/logger.js';
import { MOD_BRANCH_SCOPES, branchScopeOf } from '../utils/access.js';
import { EMPLOYEE_BRANCHES } from '../utils/employees.js';
import {
  isAccountLocked,
  recordFailedAttempt,
  recordSuccessfulLogin,
  getRemainingLockMinutes
} from '../utils/loginRateLimiter.js';

export const loginUser = atomic(async (req, res, next) => {
  try {
    const { username, password } = req.body;

    if (!username || !password) {
      res.status(400);
      throw new Error('Please provide both username and password.');
    }

    // Check if account is temporarily locked (15 failed attempts in 10 minutes)
    if (isAccountLocked(username)) {
      const remainingMinutes = getRemainingLockMinutes(username);
      res.status(429);
      throw new Error(
        `Account temporarily locked due to too many failed login attempts (15 in 10 minutes). Please contact an administrator or moderator to unlock your account, or wait ${remainingMinutes} minute(s).`
      );
    }

    // Usernames are matched without regard to letter case ("Refaay" = "refaay"). The exact spelling wins; if old
    // accounts differ only by case, the one whose password matches is used.
    const typed = String(username).trim();
    let user = await prisma.user.findUnique({ where: { username: typed } });
    if (!user) {
      const sameName = await prisma.user.findMany({ where: { username: { equals: typed, mode: 'insensitive' } } });
      user = sameName[0] || null;
      if (sameName.length > 1)
        for (const candidate of sameName)
          if (candidate.password && (await bcrypt.compare(password, candidate.password))) {
            user = candidate;
            break;
          }
    }

    if (user) auditActor(user, 'PASSWORD');
    if (user && user.password && (await bcrypt.compare(password, user.password))) {
      // Check Enterprise Security Flags
      if (user.isBanned) {
        res.status(403);
        throw new Error('Your account has been banned.');
      }
      if (!user.isActive) {
        res.status(403);
        throw new Error('Your account has been deactivated.');
      }

      // Successful login clears any failed attempts
      recordSuccessfulLogin(username);

      // Record lastLogin timestamp
      await prisma.user.update({
        where: { id: user.id },
        data: { lastLogin: new Date() }
      });

      // Log the action
      await logAction('LOGIN_LOCAL', 'User logged in via local password authentication', user.username);

      res.json({
        success: true,
        message: 'Login successful!',
        user: {
          id: user.id,
          username: user.username,
          role: user.role,
          isActive: user.isActive,
          isBanned: user.isBanned,
          canManageBooks: Boolean(user.canManageBooks),
          canPlacementTest: Boolean(user.canPlacementTest),
          branchScope: user.branchScope ?? null,
          branches: user.branches ?? null,
          firstName: user.firstName ?? null,
          lastName: user.lastName ?? null,
          instructorId: user.instructorId ?? null
        },
        token: generateToken(user.id)
      });
    } else {
      // Record failed attempt
      recordFailedAttempt(username);
      res.status(401);
      throw new Error('Invalid username or password');
    }
  } catch (error) {
    next(error);
  }
});

export const registerUser = atomic(async (req, res, next) => {
  try {
    const { username, password, role } = req.body;

    const ALLOWED_ROLES = ['admin', 'mod', 'user'];
    if (role && !ALLOWED_ROLES.includes(role)) {
      res.status(400);
      throw new Error(`Invalid role specified. Allowed roles are: ${ALLOWED_ROLES.join(', ')}`);
    }

    // Enforce creation hierarchy
    let assignedRole = 'user';
    // Admins create anyone. The main mod creates users and branch mods (a branch is required).
    // Branch mods create users only.
    if (role && role !== 'user') {
      const mainMod = req.user.role === 'mod' && !req.user.branchScope;
      if (req.user.role === 'admin') assignedRole = role;
      else if (mainMod && role === 'mod' && req.body.branchScope) assignedRole = 'mod';
      else {
        res.status(403);
        throw new Error(
          mainMod ? 'The main mod can create users and branch mods only.' : 'Mods can only create standard Users.'
        );
      }
    }

    // Usernames are unique regardless of letter case, since sign-in ignores case.
    const userExists = await prisma.user.findFirst({
      where: { username: { equals: String(username || '').trim(), mode: 'insensitive' } }
    });
    if (userExists) {
      res.status(400);
      throw new Error(`Username is already taken (${userExists.username}). Usernames ignore upper and lower case.`);
    }

    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    const branchScope = assignedRole === 'mod' && req.body.branchScope ? req.body.branchScope : null;
    if (branchScope && !MOD_BRANCH_SCOPES.includes(branchScope)) {
      res.status(400);
      throw new Error(`Choose main mod or one of: ${MOD_BRANCH_SCOPES.join(', ')}.`);
    }
    // Users see only their branches. The main mod and admins choose them; a branch mod's new user gets
    // that mod's branch.
    let branches = null;
    if (assignedRole === 'user') {
      const requested = Array.isArray(req.body.branches) ? req.body.branches.map(b => String(b).toUpperCase()) : [];
      if (requested.some(b => !EMPLOYEE_BRANCHES.includes(b))) {
        res.status(400);
        throw new Error('Choose valid branches.');
      }
      branches = branchScopeOf(req.user)
        ? branchScopeOf(req.user)
        : EMPLOYEE_BRANCHES.filter(b => requested.includes(b)).join(',') || null;
    }
    const user = await prisma.user.create({
      data: {
        username,
        password: hashedPassword,
        role: assignedRole,
        branchScope,
        branches,
        ...readNames(req.body)
      }
    });

    await logAction('USER_CREATED', `Created new account with role: ${assignedRole}`, req.user.username, user.username);

    res.status(201).json({
      success: true,
      message: `User ${user.username} was created successfully!`,
      user: {
        id: user.id,
        username: user.username,
        role: user.role
      }
    });
  } catch (error) {
    next(error);
  }
});

export const getUserProfile = async (req, res, next) => {
  try {
    if (req.user) {
      res.json({
        success: true,
        user: req.user // req.user is safely fetched and stripped of password by the middleware
      });
    } else {
      res.status(404);
      throw new Error('User not found');
    }
  } catch (error) {
    next(error);
  }
};

// In-memory store for used JTIs to prevent replay attacks
const usedJtis = new Set();

export const ssoLogin = atomic(async (req, res, next) => {
  try {
    const { token } = req.body;

    if (!token) {
      res.status(400);
      throw new Error('No SSO token provided');
    }

    // 1. Verify Signature & Expiry using the SSO-specific secret
    if (!process.env.SSO_JWT_SECRET)
      return res.status(503).json({ error: 'SSO is not configured for this deployment.' });
    const decoded = jwt.verify(token, process.env.SSO_JWT_SECRET, {
      algorithms: ['HS256'],
      ...(process.env.SSO_AUDIENCE ? { audience: process.env.SSO_AUDIENCE } : {})
    });
    if (typeof decoded.username !== 'string' || !decoded.username.trim() || decoded.username.length > 100)
      return res.status(400).json({ error: 'Invalid SSO account identity.' });
    if (decoded.username.trim().toLowerCase() === 'main-admin')
      return res.status(403).json({ error: 'The local recovery administrator cannot sign in through SSO.' });

    // 2. Prevent Replay Attacks using JTI
    if (!decoded.jti) {
      res.status(400);
      throw new Error('Invalid SSO token payload (missing jti)');
    }

    if (usedJtis.has(decoded.jti)) {
      res.status(403);
      throw new Error('SSO token has already been used (Replay Attack Prevented)');
    }
    usedJtis.add(decoded.jti);

    // Automatically clean up the JTI after 30 seconds to prevent memory leaks
    setTimeout(() => {
      usedJtis.delete(decoded.jti);
    }, 30000);

    const { username, email, role } = decoded;

    const ALLOWED_ROLES = ['admin', 'mod', 'user'];
    const validRole = role && ALLOWED_ROLES.includes(role) ? role : 'user';
    const effectiveRole = username === 'main-admin' ? 'admin' : validRole;

    // 3. Auto-Provisioning & Sync
    let user = await prisma.user.findUnique({ where: { username } });

    if (!user) {
      // User doesn't exist, auto-provision them instantly!
      user = await prisma.user.create({
        data: {
          username,
          email: email || null,
          role: effectiveRole
          // password remains null since they are authenticating via SSO
        }
      });
    } else {
      // User exists, sync their data (ensure Finance Manager respects SSO portal role, but protect main-admin)
      const updateData = {
        email: email || user.email,
        role: username === 'main-admin' ? 'admin' : role && ALLOWED_ROLES.includes(role) ? role : user.role
      };
      if (username === 'main-admin') {
        updateData.isActive = true;
        updateData.isBanned = false;
      }
      user = await prisma.user.update({
        where: { username },
        data: updateData
      });
    }

    auditActor(user, 'SSO');
    // 4. Generate Local Session (same as normal login)
    if (user.isBanned) {
      res.status(403);
      throw new Error('Your account has been banned.');
    }
    if (!user.isActive) {
      res.status(403);
      throw new Error('Your account has been deactivated.');
    }

    // Update lastLogin timestamp
    await prisma.user.update({
      where: { id: user.id },
      data: { lastLogin: new Date() }
    });

    // Log the action
    await logAction('LOGIN_SSO', 'User logged in via AAST SSO Portal', user.username);

    res.json({
      success: true,
      message: 'SSO Login successful!',
      user: {
        id: user.id,
        username: user.username,
        role: user.role,
        isActive: user.isActive,
        isBanned: user.isBanned,
        canManageBooks: Boolean(user.canManageBooks),
          canPlacementTest: Boolean(user.canPlacementTest),
        branchScope: user.branchScope ?? null,
        branches: user.branches ?? null
      },
      token: generateToken(user.id, 'SSO') // Issue a standard local token!
    });
  } catch (error) {
    res.status(401);
    next(new Error(error.message || 'SSO Authentication Failed'));
  }
});

export const logoutUser = (req, res) => res.json({ message: 'Signed out.' });

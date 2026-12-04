import React, { createContext, useContext, useState, useEffect } from 'react';
import {
  getAuth,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  User
} from 'firebase/auth';
import { initializeApp, getApps, getApp } from 'firebase/app';
import { getAnalytics, isSupported } from 'firebase/analytics';
import { getDatabase, ref, set, get, push, onValue } from 'firebase/database';
import { useRouter } from 'next/router';

const firebaseConfig = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
  databaseURL: process.env.NEXT_PUBLIC_FIREBASE_DATABASE_URL,
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
  storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
  measurementId: process.env.NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID
};

// Check if Firebase is configured (allows local-only pages to run without Firebase env vars)
const hasFirebaseConfig = !!(
  firebaseConfig.apiKey &&
  firebaseConfig.projectId &&
  firebaseConfig.databaseURL
);

const app = hasFirebaseConfig
  ? (getApps().length === 0 ? initializeApp(firebaseConfig) : getApp())
  : null;
const auth = app ? getAuth(app) : null;
const database = app ? getDatabase(app) : null;

// Initialize Analytics (only in browser when Firebase is configured)
if (typeof window !== 'undefined' && app) {
  isSupported().then((supported) => {
    if (supported) {
      getAnalytics(app);
    }
  });
}

interface AuthContextType {
  user: User | null;
  loading: boolean;
  isAdmin: boolean;
  userDevices: string[];
  userDrone: string | null;
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (email: string, password: string) => Promise<void>;
  createUser: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [isAdmin, setIsAdmin] = useState(false);
  const [userDevices, setUserDevices] = useState<string[]>([]);
  const [userDrone, setUserDrone] = useState<string | null>(null);
  const router = useRouter();

  useEffect(() => {
    if (!auth || !database) {
      setLoading(false);
      return;
    }

    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      setUser(user);

      // Check if user is admin using custom claims
      if (user) {
        try {
          const idTokenResult = await user.getIdTokenResult();
          const adminClaim = idTokenResult.claims.admin === true || idTokenResult.claims.admin === 'true';
          setIsAdmin(adminClaim);

          // Fallback to email check for backward compatibility
          if (!adminClaim && (user.email === 'admin@atamagri.com' || user.email === 'abdulrosyid6122004@gmail.com')) {
            setIsAdmin(true);
          }

          // Load user's assigned devices
          const userDeviceRef = ref(database, `users/${user.uid}/devices`);
          const userDroneRef = ref(database, `users/${user.uid}/drone`);

          const devicesSnapshot = await get(userDeviceRef);
          const droneSnapshot = await get(userDroneRef);

          if (devicesSnapshot.exists()) {
            const devices = devicesSnapshot.val();
            // Handle both object and string formats
            if (typeof devices === 'object') {
              setUserDevices(Object.values(devices));
            } else if (typeof devices === 'string') {
              setUserDevices([devices]);
            } else {
              setUserDevices([]);
            }
          } else {
            setUserDevices([]);
          }

          if (droneSnapshot.exists()) {
            setUserDrone(droneSnapshot.val());
          } else {
            setUserDrone(null);
          }
        } catch (error) {
          console.error('Error checking admin status:', error);
          // Fallback to email check
          if (user.email === 'admin@atamagri.com' || user.email === 'abdulrosyid6122004@gmail.com') {
            setIsAdmin(true);
          } else {
            setIsAdmin(false);
          }
        }
      } else {
        setIsAdmin(false);
        setUserDevices([]);
        setUserDrone(null);
      }

      setLoading(false);
    });

    return unsubscribe;
  }, []);

  const signIn = async (email: string, password: string) => {
    if (!auth) throw new Error('Firebase Auth is not configured');
    try {
      await signInWithEmailAndPassword(auth, email, password);
      router.push('/dashboard');
    } catch (error) {
      console.error('Sign in error:', error);
      throw error;
    }
  };

  const signUp = async (email: string, password: string) => {
    if (!auth) throw new Error('Firebase Auth is not configured');
    try {
      await createUserWithEmailAndPassword(auth, email, password);
      router.push('/dashboard');
    } catch (error) {
      console.error('Sign up error:', error);
      throw error;
    }
  };

  const createUser = async (email: string, password: string) => {
    if (!auth) throw new Error('Firebase Auth is not configured');
    try {
      // Store current user info
      const currentUser = auth.currentUser;

      // Create new user
      const userCredential = await createUserWithEmailAndPassword(auth, email, password);

      // Sign out the newly created user
      await signOut(auth);

      // If there was a current user (admin), sign them back in
      // Note: In production, use Firebase Admin SDK via Cloud Functions instead
      if (currentUser && currentUser.email) {
        // Admin will need to re-authenticate after creating a user
        // This is a limitation of client-side user creation
        router.push('/login?message=User created successfully. Please sign in again.');
      }

    } catch (error) {
      console.error('Create user error:', error);
      throw error;
    }
  };

  const logout = async () => {
    if (!auth) return;
    try {
      await signOut(auth);
      router.push('/login');
    } catch (error) {
      console.error('Logout error:', error);
      throw error;
    }
  };

  return (
    <AuthContext.Provider value={{ user, loading, isAdmin, userDevices, userDrone, signIn, signUp, createUser, logout }}>
      {children}
    </AuthContext.Provider>
  );
};
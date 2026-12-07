# Consumer R8 rules, applied to the app's release build (Expo SDK 58 minifies release by default).

# WorkManager 2.10 pulls in Room 2.6, whose rule keeps RoomDatabase subclasses but not their
# no-arg constructor. R8 full mode strips it, and WorkManager's startup initializer then crashes
# with NoSuchMethodException: androidx.work.impl.WorkDatabase_Impl.<init> [].
-keep class * extends androidx.room.RoomDatabase { <init>(); }

# Our tracker is small; keep it whole so phone crash reports stay readable and nothing that
# Android or WorkManager instantiates by name can be stripped or renamed.
-keep class net.tgxn.outside.tracker.** { *; }

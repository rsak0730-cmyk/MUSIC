# Gradle failure (assembleDebug)

```
Downloading https://services.gradle.org/distributions/gradle-8.14.3-all.zip
.....................10%.....................20%......................30%.....................40%......................50%.....................60%.....................70%......................80%.....................90%......................100%

Welcome to Gradle 8.14.3!

Here are the highlights of this release:
 - Java 24 support
 - GraalVM Native Image toolchain selection
 - Enhancements to test reporting
 - Build Authoring improvements

For more details see https://docs.gradle.org/8.14.3/release-notes.html

To honour the JVM settings for this build a single-use Daemon process will be forked. For more on this, please refer to https://docs.gradle.org/8.14.3/userguide/gradle_daemon.html#sec:disabling_the_daemon in the Gradle documentation.
Daemon will be stopped at the end of the build 

> Configure project :app
WARNING: Using flatDir should be avoided because it doesn't support any meta-data formats.

> Configure project :capacitor-cordova-android-plugins
WARNING: Using flatDir should be avoided because it doesn't support any meta-data formats.

> Task :app:preBuild UP-TO-DATE
> Task :app:preDebugBuild UP-TO-DATE
> Task :app:mergeDebugNativeDebugMetadata NO-SOURCE
> Task :capacitor-android:preBuild UP-TO-DATE
> Task :capacitor-android:preDebugBuild UP-TO-DATE
> Task :capacitor-app:preBuild UP-TO-DATE
> Task :capacitor-app:preDebugBuild UP-TO-DATE
> Task :capacitor-cordova-android-plugins:preBuild UP-TO-DATE
> Task :capacitor-cordova-android-plugins:preDebugBuild UP-TO-DATE
> Task :app:javaPreCompileDebug
> Task :capacitor-app:writeDebugAarMetadata
> Task :capacitor-android:writeDebugAarMetadata
> Task :capacitor-haptics:preBuild UP-TO-DATE
> Task :capacitor-haptics:preDebugBuild UP-TO-DATE
> Task :capacitor-cordova-android-plugins:writeDebugAarMetadata
> Task :capacitor-keyboard:preBuild UP-TO-DATE
> Task :capacitor-keyboard:preDebugBuild UP-TO-DATE
> Task :capacitor-haptics:writeDebugAarMetadata
> Task :capacitor-network:preBuild UP-TO-DATE
> Task :capacitor-network:preDebugBuild UP-TO-DATE
> Task :capacitor-preferences:preBuild UP-TO-DATE
> Task :capacitor-preferences:preDebugBuild UP-TO-DATE
> Task :capacitor-network:writeDebugAarMetadata
> Task :capacitor-splash-screen:preBuild UP-TO-DATE
> Task :capacitor-splash-screen:preDebugBuild UP-TO-DATE
> Task :capacitor-keyboard:writeDebugAarMetadata
> Task :capacitor-preferences:writeDebugAarMetadata
> Task :capacitor-status-bar:preBuild UP-TO-DATE
> Task :capacitor-status-bar:preDebugBuild UP-TO-DATE
> Task :capacitor-splash-screen:writeDebugAarMetadata
> Task :capacitor-status-bar:writeDebugAarMetadata
> Task :capacitor-android:processDebugNavigationResources
> Task :capacitor-app:processDebugNavigationResources
> Task :capacitor-cordova-android-plugins:processDebugNavigationResources
> Task :app:checkDebugAarMetadata
> Task :capacitor-haptics:processDebugNavigationResources
> Task :capacitor-keyboard:processDebugNavigationResources
> Task :capacitor-network:processDebugNavigationResources
> Task :capacitor-preferences:processDebugNavigationResources
> Task :capacitor-splash-screen:processDebugNavigationResources
> Task :capacitor-status-bar:processDebugNavigationResources
> Task :app:processDebugNavigationResources
> Task :app:generateDebugResValues
> Task :capacitor-android:generateDebugResValues
> Task :app:compileDebugNavigationResources
> Task :capacitor-android:generateDebugResources
> Task :capacitor-android:packageDebugResources
> Task :capacitor-app:generateDebugResValues
> Task :capacitor-app:generateDebugResources
> Task :capacitor-app:packageDebugResources
> Task :capacitor-cordova-android-plugins:generateDebugResValues
> Task :capacitor-cordova-android-plugins:generateDebugResources
> Task :capacitor-cordova-android-plugins:packageDebugResources
> Task :capacitor-haptics:generateDebugResValues
> Task :capacitor-haptics:generateDebugResources
> Task :capacitor-haptics:packageDebugResources
> Task :capacitor-keyboard:generateDebugResValues
> Task :capacitor-keyboard:generateDebugResources
> Task :capacitor-keyboard:packageDebugResources
> Task :capacitor-network:generateDebugResValues
> Task :capacitor-network:generateDebugResources
> Task :capacitor-network:packageDebugResources
> Task :capacitor-preferences:generateDebugResValues
> Task :capacitor-preferences:generateDebugResources
> Task :capacitor-preferences:packageDebugResources
> Task :capacitor-splash-screen:generateDebugResValues
> Task :capacitor-splash-screen:generateDebugResources
> Task :capacitor-splash-screen:packageDebugResources
> Task :capacitor-status-bar:generateDebugResValues
> Task :capacitor-status-bar:generateDebugResources
> Task :capacitor-status-bar:packageDebugResources
> Task :app:mapDebugSourceSetPaths
> Task :app:generateDebugResources

> Task :app:mergeDebugResources FAILED
ERROR: [drawable/splash] /home/runner/work/MUSIC/MUSIC/android/app/src/main/res/drawable/splash.png [drawable/splash] /home/runner/work/MUSIC/MUSIC/android/app/src/main/res/drawable/splash.xml: Resource and asset merger: Duplicate resources

[Incubating] Problems report is available at: file:///home/runner/work/MUSIC/MUSIC/android/build/reports/problems/problems-report.html

FAILURE: Build failed with an exception.

* What went wrong:
Execution failed for task ':app:mergeDebugResources'.
> [drawable/splash] /home/runner/work/MUSIC/MUSIC/android/app/src/main/res/drawable/splash.png	[drawable/splash] /home/runner/work/MUSIC/MUSIC/android/app/src/main/res/drawable/splash.xml: Error: Duplicate resources

* Try:
> Run with --info or --debug option to get more log output.
> Run with --scan to get full insights.
> Get more help at https://help.gradle.org.

* Exception is:
org.gradle.api.tasks.TaskExecutionException: Execution failed for task ':app:mergeDebugResources'.
Caused by: com.android.build.gradle.tasks.ResourceException: [drawable/splash] /home/runner/work/MUSIC/MUSIC/android/app/src/main/res/drawable/splash.png	[drawable/splash] /home/runner/work/MUSIC/MUSIC/android/app/src/main/res/drawable/splash.xml: Error: Duplicate resources
Caused by: [drawable/splash] /home/runner/work/MUSIC/MUSIC/android/app/src/main/res/drawable/splash.png	[drawable/splash] /home/runner/work/MUSIC/MUSIC/android/app/src/main/res/drawable/splash.xml: Error: Duplicate resources
	... 153 more


Deprecated Gradle features were used in this build, making it incompatible with Gradle 9.0.
```

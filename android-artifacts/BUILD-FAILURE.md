# Gradle failure (assembleRelease)

```
To honour the JVM settings for this build a single-use Daemon process will be forked. For more on this, please refer to https://docs.gradle.org/8.14.3/userguide/gradle_daemon.html#sec:disabling_the_daemon in the Gradle documentation.
Daemon will be stopped at the end of the build 

> Configure project :app
WARNING: Using flatDir should be avoided because it doesn't support any meta-data formats.

> Configure project :capacitor-cordova-android-plugins
WARNING: Using flatDir should be avoided because it doesn't support any meta-data formats.

> Task :app:preBuild UP-TO-DATE
> Task :app:preReleaseBuild UP-TO-DATE
> Task :app:mergeReleaseJniLibFolders
> Task :capacitor-android:preBuild UP-TO-DATE
> Task :capacitor-android:preReleaseBuild UP-TO-DATE
> Task :capacitor-android:mergeReleaseJniLibFolders
> Task :capacitor-android:mergeReleaseNativeLibs NO-SOURCE
> Task :capacitor-app:preBuild UP-TO-DATE
> Task :capacitor-app:preReleaseBuild UP-TO-DATE
> Task :capacitor-android:copyReleaseJniLibsProjectOnly
> Task :capacitor-app:mergeReleaseJniLibFolders
> Task :capacitor-app:mergeReleaseNativeLibs NO-SOURCE
> Task :capacitor-cordova-android-plugins:preBuild UP-TO-DATE
> Task :capacitor-cordova-android-plugins:preReleaseBuild UP-TO-DATE
> Task :capacitor-app:copyReleaseJniLibsProjectOnly
> Task :capacitor-cordova-android-plugins:mergeReleaseJniLibFolders
> Task :capacitor-cordova-android-plugins:mergeReleaseNativeLibs NO-SOURCE
> Task :capacitor-haptics:preBuild UP-TO-DATE
> Task :capacitor-haptics:preReleaseBuild UP-TO-DATE
> Task :capacitor-cordova-android-plugins:copyReleaseJniLibsProjectOnly
> Task :capacitor-haptics:mergeReleaseJniLibFolders
> Task :capacitor-haptics:mergeReleaseNativeLibs NO-SOURCE
> Task :capacitor-keyboard:preBuild UP-TO-DATE
> Task :capacitor-keyboard:preReleaseBuild UP-TO-DATE
> Task :capacitor-haptics:copyReleaseJniLibsProjectOnly
> Task :capacitor-keyboard:mergeReleaseJniLibFolders
> Task :capacitor-keyboard:mergeReleaseNativeLibs NO-SOURCE
> Task :capacitor-network:preBuild UP-TO-DATE
> Task :capacitor-network:preReleaseBuild UP-TO-DATE
> Task :capacitor-keyboard:copyReleaseJniLibsProjectOnly
> Task :capacitor-network:mergeReleaseJniLibFolders
> Task :capacitor-network:mergeReleaseNativeLibs NO-SOURCE
> Task :capacitor-preferences:preBuild UP-TO-DATE
> Task :capacitor-preferences:preReleaseBuild UP-TO-DATE
> Task :capacitor-network:copyReleaseJniLibsProjectOnly
> Task :capacitor-preferences:mergeReleaseJniLibFolders
> Task :capacitor-preferences:mergeReleaseNativeLibs NO-SOURCE
> Task :capacitor-splash-screen:preBuild UP-TO-DATE
> Task :capacitor-preferences:copyReleaseJniLibsProjectOnly
> Task :capacitor-splash-screen:preReleaseBuild UP-TO-DATE
> Task :capacitor-splash-screen:mergeReleaseJniLibFolders
> Task :capacitor-splash-screen:mergeReleaseNativeLibs NO-SOURCE
> Task :capacitor-status-bar:preBuild UP-TO-DATE
> Task :capacitor-status-bar:preReleaseBuild UP-TO-DATE
> Task :capacitor-splash-screen:copyReleaseJniLibsProjectOnly
> Task :capacitor-status-bar:mergeReleaseJniLibFolders
> Task :capacitor-status-bar:mergeReleaseNativeLibs NO-SOURCE
> Task :capacitor-status-bar:copyReleaseJniLibsProjectOnly
> Task :capacitor-android:generateReleaseResValues
> Task :app:mergeReleaseNativeLibs NO-SOURCE
> Task :app:stripReleaseDebugSymbols NO-SOURCE
> Task :app:extractReleaseNativeSymbolTables NO-SOURCE
> Task :app:mergeReleaseNativeDebugMetadata NO-SOURCE
> Task :capacitor-android:generateReleaseResources
> Task :capacitor-android:packageReleaseResources
> Task :capacitor-android:processReleaseNavigationResources
> Task :capacitor-app:generateReleaseResValues
> Task :capacitor-android:javaPreCompileRelease
> Task :capacitor-app:generateReleaseResources
> Task :capacitor-app:packageReleaseResources
> Task :capacitor-app:processReleaseNavigationResources
> Task :capacitor-haptics:generateReleaseResValues
> Task :capacitor-haptics:generateReleaseResources
> Task :capacitor-app:javaPreCompileRelease
> Task :capacitor-haptics:packageReleaseResources
> Task :capacitor-haptics:processReleaseNavigationResources
> Task :capacitor-app:parseReleaseLocalResources
> Task :capacitor-haptics:javaPreCompileRelease
> Task :capacitor-haptics:parseReleaseLocalResources
> Task :capacitor-android:parseReleaseLocalResources
> Task :capacitor-keyboard:generateReleaseResValues
> Task :capacitor-keyboard:generateReleaseResources
> Task :capacitor-keyboard:packageReleaseResources
> Task :capacitor-keyboard:processReleaseNavigationResources
> Task :capacitor-app:generateReleaseRFile
> Task :capacitor-haptics:generateReleaseRFile
> Task :capacitor-android:generateReleaseRFile
> Task :capacitor-keyboard:javaPreCompileRelease
> Task :capacitor-keyboard:parseReleaseLocalResources

> Task :capacitor-android:compileReleaseJavaWithJavac
Note: Some input files use unchecked or unsafe operations.
Note: Recompile with -Xlint:unchecked for details.

> Task :capacitor-network:generateReleaseResValues
> Task :capacitor-keyboard:generateReleaseRFile
> Task :capacitor-network:generateReleaseResources
> Task :capacitor-android:bundleLibCompileToJarRelease
> Task :capacitor-network:packageReleaseResources
> Task :capacitor-app:compileReleaseJavaWithJavac
> Task :capacitor-app:bundleLibRuntimeToDirRelease
> Task :capacitor-haptics:compileReleaseJavaWithJavac
> Task :capacitor-haptics:bundleLibRuntimeToDirRelease
> Task :capacitor-keyboard:compileReleaseJavaWithJavac
> Task :capacitor-keyboard:bundleLibRuntimeToDirRelease
> Task :capacitor-network:processReleaseNavigationResources
> Task :capacitor-network:parseReleaseLocalResources
> Task :capacitor-network:generateReleaseRFile
> Task :capacitor-network:javaPreCompileRelease
> Task :capacitor-network:compileReleaseJavaWithJavac
> Task :capacitor-network:bundleLibRuntimeToDirRelease
> Task :capacitor-preferences:generateReleaseResValues
> Task :capacitor-preferences:generateReleaseResources
> Task :capacitor-preferences:packageReleaseResources
> Task :capacitor-preferences:processReleaseNavigationResources
> Task :capacitor-preferences:parseReleaseLocalResources
> Task :capacitor-splash-screen:generateReleaseResValues
> Task :capacitor-preferences:javaPreCompileRelease
> Task :capacitor-preferences:generateReleaseRFile
> Task :capacitor-splash-screen:generateReleaseResources
> Task :capacitor-preferences:compileReleaseJavaWithJavac
```

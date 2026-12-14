using System;
using System.IO;
using System.Reflection;

internal static class BuildWindowsDelta
{
    private static int Main(string[] args)
    {
        if (args.Length != 5) return 2;

        Console.OutputEncoding = new System.Text.UTF8Encoding(false);

        try
        {
            var squirrel = Assembly.LoadFrom(args[0]);
            var packageType = squirrel.GetType("Squirrel.ReleasePackage", true);
            var builderType = squirrel.GetType("Squirrel.DeltaPackageBuilder", true);
            var constructor = packageType.GetConstructor(new[] { typeof(string), typeof(bool) });
            var previous = constructor.Invoke(new object[] { args[1], true });
            var target = constructor.Invoke(new object[] { args[2], true });
            var temp = Environment.GetEnvironmentVariable("SQUIRREL_TEMP");
            if (String.IsNullOrEmpty(temp) || !Directory.Exists(temp))
                throw new InvalidOperationException("A build-owned Squirrel temporary directory is required.");
            var builder = Activator.CreateInstance(builderType, new object[] { temp });
            var signature = new[] { packageType, packageType, typeof(string) };

            var delta = builderType.GetMethod("CreateDeltaPackage", signature)
                .Invoke(builder, new[] { previous, target, args[3] });
            builderType.GetMethod("ApplyDeltaPackage", signature)
                .Invoke(builder, new[] { previous, delta, args[4] });
            return 0;
        }
        catch (TargetInvocationException error)
        {
            WriteError(error);
            return 1;
        }
        catch (Exception error)
        {
            WriteError(error);
            return 1;
        }
    }

    private static void WriteError(Exception error)
    {
        while (error.InnerException != null) error = error.InnerException;
        Console.Error.WriteLine(error.GetType().Name + ": " + error.Message);
    }
}

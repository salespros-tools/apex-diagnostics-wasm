// SPDX-License-Identifier: MIT
// Copyright (c) 2026 SalesPros
package sp.apexdiag;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Stream;

/**
 * JVM harness: checks every file of a pack's corpus against the pack's environment.
 * Usage: JvmMain <stdlib.json> <packDir> <out.tsv> [file-substring]
 * Output: one line per diagnostic "file\tstart\tend\tline\tcol\tmessage", and per-file
 * timings in out.tsv.times.
 */
public final class JvmMain {
  public static void main(String[] args) throws IOException {
    java.util.logging.LogManager.getLogManager().reset();
    Path stdlib = Path.of(args[0]);
    Path pack = Path.of(args[1]);
    String filter = args.length > 3 ? args[3].toLowerCase() : null;
    EnvSymbolProvider.trace = System.getenv("TRACE") != null;
    EnvSymbolProvider.persistClasses = System.getenv("PERSIST") != null;

    Map<String, Set<String>> sets = new HashMap<>();
    for (String k : List.of("labels", "pages", "flows", "namespaces")) {
      Path p = pack.resolve(k + ".txt");
      sets.put(k, Files.exists(p) ? new HashSet<>(Files.readAllLines(p)) : Set.of());
    }
    // stdlib.json from build-stdlib.mjs: { namespaces: {...}, types: {...} }, the browser's input.
    com.google.gson.JsonObject stdlibJson = com.google.gson.JsonParser.parseString(Files.readString(stdlib)).getAsJsonObject();
    Map<String, String> stdlibTypes = new HashMap<>();
    Map<String, String> stdlibNs = new HashMap<>();
    stdlibJson.getAsJsonObject("types").entrySet().forEach(e -> stdlibTypes.put(e.getKey(), e.getValue().getAsString()));
    stdlibJson.getAsJsonObject("namespaces").entrySet().forEach(e -> stdlibNs.put(e.getKey(), e.getValue().getAsString()));
    Host host = (kind, key) -> {
      try {
        switch (kind) {
          case "stdlib": return stdlibTypes.get(key);
          case "stdlibns": return stdlibNs.get(key);
          case "class": {
            Path p = pack.resolve("classes").resolve(key + ".cls");
            return Files.exists(p) ? Files.readString(p) : null;
          }
          case "sobject": {
            Path p = pack.resolve("sobjects").resolve(key + ".txt");
            return Files.exists(p) ? Files.readString(p) : null;
          }
          case "label": return sets.get("labels").contains(key) ? "" : null;
          case "page": return sets.get("pages").contains(key) ? "" : null;
          case "flow": return sets.get("flows").contains(key) ? "" : null;
          case "namespace": return sets.get("namespaces").contains(key) ? "" : null;
          case "namespaces": return String.join("\n", sets.get("namespaces"));
          default: return null;
        }
      } catch (IOException e) {
        throw new RuntimeException(e);
      }
    };

    // PENDING=1 simulates the extension: an org input is unknown until the check that asked for
    // it has ended; the check then runs again, until nothing is missing (at most six rounds).
    Host realHost = host;
    Set<String> known = new HashSet<>();
    Set<String> asked = new HashSet<>();
    boolean simulatePending = System.getenv("PENDING") != null;
    if (simulatePending) {
      host = (kind, key) -> {
        if (!kind.equals("class") && !kind.equals("sobject")) return realHost.lookup(kind, key);
        if (known.contains(kind + ":" + key)) return realHost.lookup(kind, key);
        asked.add(kind + ":" + key);
        return Host.PENDING;
      };
    }
    Checker checker = new Checker(host);
    if (args[2].equals("-e")) {
      // Snippet mode: JvmMain <stdlib> <pack> -e <kind> <source>...
      for (int i = 4; i < args.length; i++) {
        String src = args[i].startsWith("@") ? Files.readString(Path.of(args[i].substring(1))) : args[i];
        long t = System.nanoTime();
        String r = checker.check(src, args[3]);
        System.out.printf("[%d us] %s%n", (System.nanoTime() - t) / 1000, r.isEmpty() ? "(clean)" : r.replace("\n", "\n    "));
      }
      return;
    }
    Map<String, Double> versions = new HashMap<>();
    Path vf = pack.resolve("versions.txt");
    if (Files.exists(vf)) {
      for (String l : Files.readAllLines(vf)) {
        String[] p = l.split("\t");
        if (p.length == 2) versions.put(p[0], Double.parseDouble(p[1]));
      }
    }
    List<Path> files = new ArrayList<>();
    try (Stream<Path> s = Files.list(pack.resolve("corpus"))) {
      s.filter(p -> !p.getFileName().toString().equals("versions.txt")).sorted().forEach(files::add);
    }
    StringBuilder out = new StringBuilder();
    StringBuilder times = new StringBuilder();
    int clean = 0, checked = 0, diags = 0;
    long t0 = System.nanoTime();
    for (Path f : files) {
      String name = f.getFileName().toString();
      if (filter != null && !name.toLowerCase().contains(filter)) continue;
      String src = Files.readString(f);
      String kind = name.endsWith(".trigger") ? "trigger" : name.endsWith(".apex") ? "anon" : "class";
      long t = System.nanoTime();
      String r = checker.check(src, kind, versions.getOrDefault(name, 0.0));
      for (int round = 1; simulatePending && !asked.isEmpty() && round < 6; round++) {
        known.addAll(asked);
        asked.clear();
        r = checker.check(src, kind, versions.getOrDefault(name, 0.0));
      }
      long us = (System.nanoTime() - t) / 1000;
      checked++;
      times.append(name).append('\t').append(us).append('\n');
      if (r.isEmpty()) {
        clean++;
        continue;
      }
      for (String line : r.split("\n")) {
        out.append(name).append('\t').append(line).append('\n');
        diags++;
      }
    }
    Files.writeString(Path.of(args[2]), out.toString());
    Files.writeString(Path.of(args[2] + ".times"), times.toString());
    System.out.printf("checked %d, clean %d, diagnostics %d, %.1f s%n", checked, clean, diags, (System.nanoTime() - t0) / 1e9);
  }
}

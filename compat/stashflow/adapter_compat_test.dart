// StashFlow's own repositories, generated models and mapping code, driven against a Stash API:
// the plugin's adapter (Bearer auth, as StashFlow sends Ether's token) or a real Stash (API key).
//
// Copied into a StashFlow checkout's `test/` by compat/run-stashflow.sh, which sets:
//   STASH_URL     the server's base URL
//   STASH_AUTH    bearer | apiKey
//   STASH_SECRET  the token or API key
// The ids it reads come from the server's own lists, so the same calls run against both servers
// (compat/parity.ts diffs what they answered). A call that throws, or a reply StashFlow cannot
// turn into its entities, fails the test.
//
// Built on StashFlow's own e2e helpers (`test/e2e/support/stash_e2e.dart`): the same
// profile-bound GraphQL client the app builds.

import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:graphql/client.dart';
import 'package:stash_app_flutter/core/data/auth/auth_mode.dart';
import 'package:stash_app_flutter/core/data/repositories/graphql_saved_filter_repository.dart';
import 'package:stash_app_flutter/core/domain/entities/server_profile.dart';
import 'package:stash_app_flutter/features/galleries/data/repositories/graphql_gallery_repository.dart';
import 'package:stash_app_flutter/features/groups/data/repositories/graphql_group_repository.dart';
import 'package:stash_app_flutter/features/images/data/repositories/graphql_image_repository.dart';
import 'package:stash_app_flutter/features/performers/data/repositories/graphql_performer_repository.dart';
import 'package:stash_app_flutter/features/scenes/data/repositories/graphql_scene_marker_repository.dart';
import 'package:stash_app_flutter/features/scenes/data/repositories/graphql_scene_repository.dart';
import 'package:stash_app_flutter/features/setup/data/graphql/config.graphql.dart';
import 'package:stash_app_flutter/features/setup/data/graphql/version.graphql.dart';
import 'package:stash_app_flutter/features/studios/data/repositories/graphql_studio_repository.dart';
import 'package:stash_app_flutter/features/tags/data/repositories/graphql_tag_repository.dart';

import '../e2e/support/stash_e2e.dart';

void main() {
  final env = Platform.environment;
  final url = env['STASH_URL'] ?? '';
  final skip = url.isEmpty ? 'STASH_URL not set (compat/run-stashflow.sh sets it)' : null;
  late GraphQLClient client;

  setUpAll(() async {
    if (skip != null) return;
    final bearer = env['STASH_AUTH'] == 'bearer';
    final built = await clientFor(
      ServerProfile(
        id: 'compat',
        name: 'compat',
        baseUrl: url,
        authMode: bearer ? AuthMode.bearer : AuthMode.apiKey,
      ),
      {'api_key': env['STASH_SECRET'] ?? ''},
    );
    client = built.client;
  });

  group('StashFlow against $url', skip: skip, () {
    test('connects: version and StashDB boxes', () async {
      final version = await client.query$GetVersion();
      expect(version.exception, isNull);
      expect(version.parsedData?.version?.version, isNotEmpty);
      final boxes = await client.query$GetStashBoxes();
      expect(boxes.exception, isNull);
    });

    test('lists Scenes, in each order the app offers, and opens one', () async {
      final scenes = GraphQLSceneRepository(client);
      final page = await scenes.findScenesPage(perPage: 40);
      expect(page.scenes, isNotEmpty);
      expect(page.totalCount, greaterThanOrEqualTo(page.scenes.length));
      for (final sort in ['date', 'title', 'created_at', 'rating', 'random']) {
        await scenes.findScenes(perPage: 20, sort: sort);
      }
      await scenes.findScenes(perPage: 20, filter: page.scenes.first.title.split(' ').first);
      final scene = await scenes.getSceneById(page.scenes.first.id, refresh: true);
      expect(scene.id, page.scenes.first.id);
    });

    test('lists and opens Performers, Studios and Tags', () async {
      final performers = GraphQLPerformerRepository(client);
      final someone = (await performers.findPerformers(perPage: 40)).first;
      expect((await performers.getPerformerById(someone.id, refresh: true)).id, someone.id);
      // As a picker reads the ones already chosen.
      expect((await performers.findPerformers(ids: [someone.id])).map((p) => p.id), [someone.id]);
      await GraphQLSceneRepository(client).findScenes(perPage: 20, performerId: someone.id);

      final studios = GraphQLStudioRepository(client);
      final studio = (await studios.findStudios(perPage: 40)).first;
      expect((await studios.getStudioById(studio.id, refresh: true)).id, studio.id);
      await GraphQLSceneRepository(client).findScenes(perPage: 20, studioId: studio.id);

      final tags = GraphQLTagRepository(client);
      final tag = (await tags.findTags(perPage: 40)).first;
      expect((await tags.getTagById(tag.id, refresh: true)).id, tag.id);
      expect((await tags.findTags(ids: [tag.id])).map((t) => t.id), [tag.id]);
      await GraphQLSceneRepository(client).findScenes(perPage: 20, tagId: tag.id);
    });

    test('lists Groups and opens one', () async {
      final groups = GraphQLGroupRepository(client);
      final all = await groups.findGroups(perPage: 40);
      if (all.isNotEmpty) await groups.getGroupById(all.first.id, refresh: true);
    });

    test('lists galleries, images, markers and saved filters', () async {
      await GraphQLGalleryRepository(client).findGalleries(perPage: 20);
      await GraphQLImageRepository(client).findImages(perPage: 20);
      await GraphQLSceneMarkerRepository(client).findSceneMarkers(perPage: 20);
      final filters = GraphQLSavedFilterRepository(client);
      for (final mode in ['SCENES', 'PERFORMERS', 'STUDIOS', 'TAGS']) {
        await filters.findAll<Map<String, dynamic>>(mode: mode, fromRaw: (raw) => raw);
      }
    });

    test('keeps a rating, an O, a play and a resume point', () async {
      final scenes = GraphQLSceneRepository(client);
      final id = (await scenes.findScenesPage(perPage: 1)).scenes.first.id;
      await scenes.updateSceneRating(id, 60);
      await scenes.incrementSceneOCounter(id);
      await scenes.incrementScenePlayCount(id);
      await scenes.saveSceneActivity(id, resumeTime: 12, playDuration: 12);
      final after = await scenes.getSceneById(id, refresh: true);
      expect(after.rating100, 60);
      expect(after.oCounter, greaterThanOrEqualTo(1));
      expect(after.resumeTime, 12);
    });

    test('keeps favourites', () async {
      final performers = GraphQLPerformerRepository(client);
      final someone = (await performers.findPerformers(perPage: 1)).first;
      await performers.setPerformerFavorite(someone.id, true);
      expect((await performers.getPerformerById(someone.id, refresh: true)).favorite, isTrue);

      final studios = GraphQLStudioRepository(client);
      final studio = (await studios.findStudios(perPage: 1)).first;
      await studios.setStudioFavorite(studio.id, true);
      expect((await studios.getStudioById(studio.id, refresh: true)).favorite, isTrue);

      final tags = GraphQLTagRepository(client);
      final tag = (await tags.findTags(perPage: 1)).first;
      await tags.setTagFavorite(tag.id, true);
      expect((await tags.getTagById(tag.id, refresh: true)).favorite, isTrue);
    });
  });
}

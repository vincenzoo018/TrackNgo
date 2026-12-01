<?php

namespace Tests\Feature;

use App\Models\Department;
use App\Models\Document;
use App\Models\DocumentType;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

/**
 * POST /documents/{id}/archive takes a document out of every office's lists. Only an Administrator may archive, and
 * only a finished document. (Dec 2026 audit: before this, any signed-in user could archive any document by its id.)
 */
class ArchiveAccessTest extends TestCase
{
    use RefreshDatabase;

    private Department $engineering;
    private Department $hrOffice;
    private User $admin;
    private User $clerk;
    private User $head;
    private User $hr;

    protected function setUp(): void
    {
        parent::setUp();
        $this->withoutVite();

        $this->engineering = Department::create(['department_name' => "City Engineer's Office", 'code' => 'CEO', 'is_active' => true]);
        $this->hrOffice = Department::create(['department_name' => 'Human Resource Office', 'code' => 'CHRMO', 'is_active' => true]);
        $records = Department::create(['department_name' => 'Records Office', 'code' => 'REC', 'is_active' => true]);

        $this->admin = $this->makeUser('Ada', 'Admin', $records);
        $this->clerk = $this->makeUser('Juan', 'Receiving Clerk', $records);
        $this->head = $this->makeUser('Ricardo', 'Department Head', $this->engineering);
        $this->hr = $this->makeUser('Ana', 'HR', $this->hrOffice);
    }

    private function makeUser(string $firstName, string $roleName, Department $department): User
    {
        $role = Role::firstOrCreate(['role_name' => $roleName], ['position' => $roleName]);

        return User::forceCreate([
            'first_name'    => $firstName,
            'last_name'     => 'Tester',
            'email'         => strtolower($firstName) . '@example.test',
            'password'      => Hash::make('password'),
            'role_id'       => $role->role_id,
            'department_id' => $department->department_id,
            'is_active'     => true,
        ]);
    }

    /** A document filed by the clerk for the engineering office, held by its head */
    private function document(string $status): Document
    {
        static $sequence = 0;
        $sequence++;
        $type = DocumentType::firstOrCreate(['type_name' => 'Permit'], ['arta_processing_days' => 7, 'is_active' => true]);

        return Document::forceCreate([
            'reference_number'             => sprintf('CEO-2026-%04d', $sequence),
            'tracking_number'              => sprintf('RS-2026-%04d', $sequence),
            'title'                        => "Building permit {$sequence}",
            'submitted_by'                 => $this->clerk->id,
            'department_id'                => $this->engineering->department_id,
            'type_id'                      => $type->type_id,
            'classification'               => 'normal',
            'status'                       => $status,
            'current_step_index'           => 2,
            'total_steps'                  => 4,
            'current_holder_id'            => $this->head->id,
            'current_holder_department_id' => $this->engineering->department_id,
            'date_filed'                   => now(),
        ]);
    }

    public function test_nobody_but_an_administrator_can_archive_a_document(): void
    {
        $document = $this->document('Accepted');

        // Someone from another office, the person holding it, and the clerk who filed it
        foreach ([$this->hr, $this->head, $this->clerk] as $user) {
            $this->actingAs($user)->postJson("/documents/{$document->document_id}/archive")->assertForbidden();
        }

        $this->assertSame('Accepted', $document->fresh()->status);
        $this->assertDatabaseMissing('audit_trail', ['document_id' => $document->document_id, 'action' => 'Archive']);
    }

    public function test_not_even_an_administrator_can_archive_a_document_that_is_still_in_progress(): void
    {
        $document = $this->document('Accepted');

        $this->actingAs($this->admin)->postJson("/documents/{$document->document_id}/archive")
            ->assertUnprocessable()
            ->assertJsonValidationErrors('status');

        $this->assertSame('Accepted', $document->fresh()->status);
    }

    public function test_nobody_deletes_a_document_not_even_the_administrator(): void
    {
        foreach (['Accepted', 'completed'] as $status) {
            $document = $this->document($status);

            $this->actingAs($this->admin)->delete("/admin/documents/{$document->document_id}")->assertMethodNotAllowed();
            $this->assertNotNull(Document::find($document->document_id));
        }
    }

    public function test_all_documents_lists_open_documents_and_the_archived_page_the_finished_ones(): void
    {
        $open = $this->document('Accepted');
        $finished = $this->document('completed');
        $ids = fn (string $url) => collect($this->actingAs($this->admin)->get($url)->assertOk()->viewData('page')['props']['dbDocuments'])->pluck('document_id')->all();

        $this->assertSame([$open->document_id], $ids('/admin/documents'));
        $this->assertSame([$finished->document_id], $ids('/admin/archived'));
    }

    public function test_the_admins_old_overdue_page_opens_the_overdue_tab_of_all_documents(): void
    {
        $this->actingAs($this->admin)->get('/admin/escalations')->assertRedirect('/admin/documents?tab=overdue');
    }

    public function test_an_administrator_archives_a_finished_document_once(): void
    {
        $document = $this->document('completed');

        $this->actingAs($this->admin)->postJson("/documents/{$document->document_id}/archive")->assertOk();
        $this->assertSame('archived', $document->fresh()->status);
        $this->assertDatabaseHas('audit_trail', ['document_id' => $document->document_id, 'action' => 'Archive']);

        // A second time is refused
        $this->actingAs($this->admin)->postJson("/documents/{$document->document_id}/archive")->assertUnprocessable();
    }
}
